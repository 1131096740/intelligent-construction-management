import { ContractOperatingSourceAdapter } from "../contract/contract-operating-source.adapter";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { Prisma } from "@prisma/client";
import { ContractEconomicReviewService } from "../contract-ledger/contract-economic-review.service";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { PDFDocument } from "pdf-lib";
import { createHash, randomUUID } from "node:crypto";
import { createTemplateTestServer } from "./template-management.test-support";
import { createTask09Draft } from "./task09-draft-template.test-support";
import { confirmedBodyLayout, saveBody, type Body } from "./task10-body.test-support";
import { loginTemplateActor } from "./template-selection.test-support";
import { openDirectPendingDraft } from "./task12-direct-pending.test-support";
import * as generatedArchiveInstallation from "../contract/contract-generated-archive-installation";
import { PrivateFileStorage } from "../file/file.service";

function buildSyntheticPdf(label: string): Buffer {
  return Buffer.from(
    `%PDF-1.4\n%${label}\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n`,
    "utf8"
  );
}

describe("任务12 当前正文正式提交（真实HTTP，合成持久层及私有文件）", () => {
  it("对上生成审批核对真实纸面双方和安装资格，撤回重提后仅当前轮次单次交接", async () => {
    const server = await createTemplateTestServer({ draftWorkbench: true, generatedArchivePreparation: true, dutyNotifications: true });
    try {
      const layout = await confirmedBodyLayout(server);
      const draft = await createTask09Draft(server, "capped", "material_purchase", "upward");
      await server.store.prisma.projectMember.create({ data: { projectId: draft.projectId, userId: "staff", positionKey: "contract_staff" } });
      const duties = [
        { index: 0, actor: "manager", role: "project_manager", projectId: draft.projectId },
        { index: 1, actor: "employee", role: "material_director", projectId: null },
        { index: 2, actor: "director", role: "contract_director", projectId: null },
        { index: 3, actor: "finance", role: "finance_director", projectId: null },
        { index: 4, actor: "employee", role: "deputy_general_manager", projectId: null },
        { index: 5, actor: "employee", role: "general_manager", projectId: null }
      ];
      const signatureBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9e0AAAAASUVORK5CYII=", "base64");
      const tokens = new Map<string, string>();
      for (const duty of duties) {
        await server.store.prisma.position.upsert({ where: { id: duty.role }, create: { id: duty.role, key: duty.role }, update: {} });
        if (duty.role !== "contract_director") {
          await server.store.prisma.userPosition.create({ data: { userId: duty.actor, positionId: duty.role, projectId: duty.projectId } });
        }
        if (!tokens.has(duty.actor)) {
          const signature = await server.files.uploadPrivateFile({ originalName: "合成审批签字.png", mimeType: "image/png", sizeBytes: signatureBytes.length, buffer: signatureBytes, uploadedByUserId: duty.actor });
          await server.store.prisma.handwrittenSignatureVersion.create({ data: { userId: duty.actor, source: "canvas", fileId: signature.id, contentSha256: createHash("sha256").update(signatureBytes).digest("hex") } });
          tokens.set(duty.actor, await loginTemplateActor(server, duty.actor));
        }
      }
      const companyId = randomUUID(), companyVersionId = randomUUID(), joinedVersionId = randomUUID();
      const companyName = "本项目我方参与公司", companyCreditCode = "91310000123456789X", companyAddress = "当前注册地址";
      await server.store.prisma.companyEntity.create({ data: { id: companyId, isActive: true, dataStatus: "complete", currentVersionNo: 2 } });
      for (const [id, versionNo, name] of [[companyVersionId, 2, companyName], [joinedVersionId, 1, "加入时我方公司"]] as const) {
        await server.store.prisma.companyEntityVersion.create({ data: { id, companyEntityId: companyId, versionNo, name, unifiedSocialCreditCode: companyCreditCode, registeredAddress: companyAddress, isActive: true } });
      }
      const participation = await server.store.prisma.projectParticipatingCompany.create({ data: { projectId: draft.projectId, companyEntityId: companyId, companyEntityVersionId: joinedVersionId, companyNameSnapshot: "加入时我方公司", companyCreditCodeSnapshot: companyCreditCode, effectiveFrom: new Date("2026-01-01T00:00:00.000Z"), endedAt: null } });
      const enterpriseId = randomUUID(), enterpriseVersionId = randomUUID();
      const enterpriseName = "本项目实际施工企业", enterpriseCreditCode = "91310000123456789A";
      await server.store.prisma.businessParty.create({ data: { id: enterpriseId, name: enterpriseName, status: "active" } });
      await server.store.prisma.businessPartyVersion.create({ data: { id: enterpriseVersionId, businessPartyId: enterpriseId, versionNo: 1, snapshot: { name: enterpriseName, unifiedSocialCreditCode: enterpriseCreditCode } } });
      const assignment = await server.store.prisma.projectAffiliateAssignment.create({ data: { projectId: draft.projectId, businessPartyId: enterpriseId, businessPartyVersionId: enterpriseVersionId, affiliateNameSnapshot: enterpriseName, affiliateCreditCodeSnapshot: enterpriseCreditCode, effectiveFrom: new Date("2026-01-01T00:00:00.000Z"), endedAt: null } });

      const workbench = () => fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(response => response.json());
      const save = async (documentBody?: object) => {
        const { version, bills } = await workbench();
        const response = await fetch(draft.base, { method: "PUT", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify({
          idempotencyKey: randomUUID(), saveKind: "manual", expectedRevision: version.draftRevision, changedSections: ["draft", "parties"],
          draft: { numericProtocolVersion: 2, companyEntityId: companyId, draftData: { contractName: "对上生成合成材料合同", contractBasics: { businessType: "material_purchase", relationship: "upward", amountBasis: "tax_inclusive", invoiceStatus: "pending" }, ...(documentBody ? { documentBody } : {}) }, clauses: [], pricingNature: "unit_price", amountSource: "bill_sum", layoutTemplateVersionId: layout.id, taxFacts: { invoiceType: null, taxMode: "single_rate", defaultTaxRatePercent: null, source: "contract_document" } },
          parties: [{ roleKey: "party_b", displayOrder: 0, businessPartyVersionId: enterpriseVersionId, snapshot: {} }],
          bills: bills.map((bill: { billKey: string; revision: number }) => ({ billKey: bill.billKey, expectedRevision: bill.revision, numericProtocolVersion: 2, rows: [] })),
          paymentTerms: null, attachments: [], negotiationDocuments: { referencedGeneratedDocumentIds: [] }
        }) });
        expect({ status: response.status, body: response.status === 200 ? null : await response.json() }).toEqual({ status: 200, body: null });
      };
      await save();
      const body = await fetch(`${draft.base}/document-body`, { headers: draft.headers }).then(response => response.json()) as Body;
      expect(body.blocks.map(block => block.text)).toEqual(expect.arrayContaining([`甲方：${companyName}`, `乙方：${enterpriseName}`]));
      await save({ protocolVersion: 1, layoutTemplateVersionId: layout.id, sourceSha256: layout.sha256, edits: [], additions: [] });
      const { version } = await workbench();
      expect(version.draftData.directSigningInput).toBeUndefined();
      expect(version.draftData.companyEntitySelection).toMatchObject({ id: companyId, versionId: companyVersionId });
      const queuePreview = () => fetch(`${draft.base}/preview-generation`, { method: "POST", headers: draft.headers, body: JSON.stringify({ sourceRevision: version.draftRevision }) });
      await server.store.prisma.companyEntity.update({ where: { id: companyId }, data: { currentVersionNo: 3 } });
      const stalePreview = await queuePreview();
      expect({ status: stalePreview.status, body: await stalePreview.json() }).toMatchObject({ status: 400, body: { message: expect.stringContaining("我方公司主体资料已更新或不再可用") } });
      expect(await server.store.prisma.contractGeneratedDocument.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
      await server.store.prisma.companyEntity.update({ where: { id: companyId }, data: { currentVersionNo: 2 } });
      const queue = await queuePreview();
      const queued = await queue.json();
      expect({ status: queue.status, queued }).toMatchObject({ status: 201, queued: { generationId: expect.any(String) } });
      const doc = await server.store.prisma.contractGeneratedDocument.findUnique({ where: { id: queued.generationId } });
      expect(doc?.inputSnapshot).toMatchObject({ renderInput: { values: {
        "party.party_a": [expect.objectContaining({ id: companyId, versionId: companyVersionId, name: companyName })],
        "party.party_b": [expect.objectContaining({ name: enterpriseName, unifiedSocialCreditCode: enterpriseCreditCode })]
      } } });
      // Use the real queued input snapshot. The generated bytes are mock-only.
      const docxBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("synthetic upward current Word")]);
      const pdfBytes = buildSyntheticPdf("synthetic upward current PDF");
      const docx = await server.files.uploadPrivateFile({ originalName: "合成正文.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docxBytes, sizeBytes: docxBytes.length, uploadedByUserId: "staff" });
      const pdf = await server.files.uploadPrivateFile({ originalName: "合成正文.pdf", mimeType: "application/pdf", buffer: pdfBytes, sizeBytes: pdfBytes.length, uploadedByUserId: "staff" });
      await server.store.prisma.contractGeneratedDocument.update({ where: { id: doc!.id }, data: { status: "success", docxFileId: docx.id, pdfFileId: pdf.id } });
      const input = { expectedRevision: version.draftRevision, idempotencyKey: randomUUID(), submissionProtocolVersion: 2, documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, generatedDocumentId: doc!.id, sourceSha256: layout.sha256, blanksReviewed: true };
      const submit = (body = input) => fetch(`${draft.base}/submission`, { method: "POST", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify(body) });
      const readReceipt = (key = input.idempotencyKey) => fetch(`${draft.base}/submission-requests/${key}`, { headers: draft.headers });
      const assertNoSubmission = async () => {
        expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(0);
        expect(await server.store.prisma.contractDraftSubmissionRequest.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
        expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.approval.submit" } })).toBe(0);
        expect(await (await readReceipt()).json()).toEqual({ status: "unknown" });
        const current = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
        expect(current).toMatchObject({ status: "draft", signingSubjectType: "draft_unconfirmed", documentContentFingerprint: version.documentContentFingerprint });
        expect((current?.draftData as Prisma.JsonObject).directSigningInput).toBeUndefined();
      };

      const oldProfile = {
        databaseOid: "13000", namespaceOid: "2200", anchorOwnerOid: "9001", currentRoleOid: "7001", sessionRoleOid: "7001",
        bindingOid: "42001", createBindingOid: "42002", versionRoutineOid: "42003", attachmentRoutineOid: "42004",
        slotRoutineOid: "42005", createBindingSha256: "1".repeat(64), backendPid: 71201, transactionId: "500003",
        restrictedRole: true, privateTechnicalAcl: true,
        routineBodies: {
          version: "bbf5b477e867355798c5b99f4c7919baccfbfe7888811eaefccb9ab88a737e9f",
          attachment: "0a0b17642f39c96064f1184fcd03e4151569136c385b2ea0d94ff67dbc5963cf",
          slot: "86dddd478fb66809deaae6875e46e2ed29436824497114d7c7a66e46403fe999",
          save: "ee7b3ccc522fa5b18f5212a54718729dd33e9a1713b3768747368a7b331efa50",
          binding: "637c42531d6e58ba08d3d5ec497ccd82874cbe0d713d0e249d794a3694755028",
          after: "1541911b049f700fbba33ee1d973fa43aab1577fa8490a7eea1c10e57cde6059",
          file: "106f9ccc402e856a5057ed0d73f7b3336bbaacdd8ed2eebe0588efef97a14aa1",
          exclusive: "e33a10adaef82631e34bc46708c1e91295ff75cc578c36592d59bd60959f2999"
        },
        triggerOids: { jg_direct_pending_version_shape: "30001", jg_direct_pending_attachment_source: "30002",
          ContractDraftAttachment_direct_archive_transfer_v1: "30003", jg_upward_pending_save_binding_immutable: "30004",
          jg_upward_pending_save_binding_no_truncate: "30005", jg_upward_pending_save_persistent_proof: "30006",
          jg_direct_pending_file_retained: "30007", jg_direct_pending_attachment_exclusive: "30008" }
      };
      let installed = false;
      let sealHandoffEnabled: boolean | undefined = undefined;
      let sealHandoffDrifts = false;
      let driftOnContinuity = false;
      let successorReads = 0;
      let completionInstalled = false;
      let archiveTransitionInstalled = false;
      let archiveTransitionExact = true;
      let completionExact = true;
      let completionDrifts = false;
      let completionReads = 0;
      const native = server.store.prisma.$queryRaw;
      server.store.prisma.$queryRaw = async (raw, ...parameters) => {
        const query = "strings" in raw ? raw : Prisma.sql(raw, ...parameters);
        const sql = query.strings.join("?").replace(/\s+/gu, " ").trim();
        if (sql.startsWith("/* contract_upward_pending_save_catalog_v1 */")) {
          return [{ ...oldProfile, dualIdentityCheck: !installed, successorOid: installed ? "42007" : null, successorReadable: installed }];
        }
        if (sql.startsWith("/* contract_generated_upward_submission_catalog_v1 */")) {
          successorReads++;
          const { databaseOid, namespaceOid, anchorOwnerOid, currentRoleOid, sessionRoleOid, bindingOid, backendPid, transactionId } = oldProfile;
          return installed ? [{ databaseOid, namespaceOid, anchorOwnerOid, currentRoleOid, sessionRoleOid, bindingOid, backendPid, transactionId,
            successorOid: "42007", constraintOid: "42008", predecessorSha256: "2".repeat(64),
            constraintSha256: (driftOnContinuity && successorReads === 2 ? "4" : "3").repeat(64), exactSuccessor: true,
            completionOid: completionInstalled ? "43001" : null, completionReadable: completionInstalled,
            archiveTransitionOid: archiveTransitionInstalled ? "44001" : null,
            sealHandoffEnabled: sealHandoffDrifts && successorReads === 2 ? false : sealHandoffEnabled }] : [];
        }
        if (sql.startsWith("/* contract_generated_upward_archive_transition_catalog_v1 */")) {
          const { databaseOid, namespaceOid, anchorOwnerOid, currentRoleOid, sessionRoleOid, bindingOid, backendPid, transactionId } = oldProfile;
          return [{ databaseOid, namespaceOid, anchorOwnerOid, currentRoleOid, sessionRoleOid, bindingOid, backendPid, transactionId,
            transitionOid: "44001", submissionOid: "42007", completionOid: "43001", guardOid: "43003",
            priorConstraintOid: "43002", priorConstraintSha256: "6".repeat(64),
            constraintOid: "44002", constraintSha256: "8".repeat(64), completionSha256: "9".repeat(64),
            exactTransition: archiveTransitionExact }];
        }
        if (sql.startsWith("/* contract_generated_upward_seal_completion_catalog_v1 */")) {
          completionReads++;
          const { databaseOid, namespaceOid, anchorOwnerOid, currentRoleOid, sessionRoleOid, bindingOid, backendPid, transactionId } = oldProfile;
          return completionInstalled ? [{ databaseOid, namespaceOid, anchorOwnerOid, currentRoleOid, sessionRoleOid, bindingOid, backendPid, transactionId,
            submissionOid: "42007", completionOid: "43001", predecessorConstraintOid: "42008", constraintOid: "43002",
            predecessorSha256: "5".repeat(64), constraintSha256: (completionDrifts && completionReads === 2 ? "7" : "6").repeat(64),
            guardOid: "43003", versionTriggerOid: "43004", roundTriggerOid: "43005", taskTriggerOid: "43006", completionTriggerOid: "43007",
            exactCompletion: completionExact && (!archiveTransitionInstalled || query.values.includes("44002")) }] : [];
        }
        return native(raw, ...parameters);
      };

      const unavailable = await submit();
      expect({ status: unavailable.status, body: await unavailable.json() }).toMatchObject({ status: 503, body: { message: expect.stringContaining("对上生成提交资格尚未核对") } });
      await assertNoSubmission();

      installed = true;
      await server.store.prisma.projectAffiliateAssignment.update({ where: { id: assignment.id }, data: { endedAt: new Date("2026-01-02T00:00:00.000Z") } });
      expect((await submit()).status).toBe(409);
      await assertNoSubmission();
      await server.store.prisma.projectAffiliateAssignment.update({ where: { id: assignment.id }, data: { endedAt: null } });

      const trace = doc!.inputSnapshot as Prisma.JsonObject;
      const renderInput = trace.renderInput as Prisma.JsonObject;
      const values = renderInput.values as Prisma.JsonObject;
      await server.store.prisma.contractGeneratedDocument.update({ where: { id: doc!.id },
        data: { inputSnapshot: { ...trace, renderInput: { ...renderInput, values: { ...values, "party.party_b": values["party.party_a"] } } } } });
      expect((await submit()).status).toBe(409);
      await assertNoSubmission();
      await server.store.prisma.contractGeneratedDocument.update({ where: { id: doc!.id }, data: { inputSnapshot: trace } });

      successorReads = 0;
      driftOnContinuity = true;
      expect((await submit()).status).toBe(503);
      expect(successorReads).toBe(2);
      await assertNoSubmission();

      successorReads = 0;
      driftOnContinuity = false;
      const versionWrites = jest.spyOn(server.store.prisma.contractVersion, "update");
      const response = await submit();
      const result = await response.json();
      expect({ status: response.status, result }).toMatchObject({ status: 201, result: { contractVersionId: draft.version.id, status: "in_approval" } });
      expect(await approvalNoticeIntents(server, result.approvalInstanceId)).toEqual([]);
      const matchingWrites = versionWrites.mock.calls.filter(([args]) => args.where.id === draft.version.id);
      expect(matchingWrites).toEqual([[expect.objectContaining({ data: expect.objectContaining({
        status: "in_approval", signingSubjectType: "upward", firstSubmittedAt: expect.any(Date),
        companyEntityVersionId: companyVersionId, affiliateBusinessPartyVersionId: enterpriseVersionId,
        readinessSnapshot: expect.any(Object)
      }) })]]);
      versionWrites.mockRestore();
      const submitted = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      expect(submitted).toMatchObject({ status: "in_approval", signingSubjectType: "upward", firstSubmittedAt: expect.any(Date),
        companyEntityIdSnapshot: companyId, companyEntityVersionId: companyVersionId, affiliateAssignmentId: assignment.id,
        affiliateBusinessPartyVersionId: enterpriseVersionId, readinessSnapshot: { signingIdentity: {
          relationship: "upward",
          company: { roleKey: "party_a", id: companyVersionId, projectParticipatingCompanyId: participation.id, joinedCompanyEntityVersionId: joinedVersionId },
          enterprise: { roleKey: "party_b", assignmentId: assignment.id, businessPartyId: enterpriseId, businessPartyVersionId: enterpriseVersionId }
        }, versionFacts: { signingSubjectType: "upward" }, generatedDocumentId: doc!.id, documentContentFingerprint: input.documentContentFingerprint } });
      const round = await server.store.prisma.approvalInstance.findMany({ where: { businessId: draft.version.id } });
      expect(round).toHaveLength(1);
      expect(round[0].frozenNodes).toEqual([
        expect.objectContaining({ executionMode: "serial", roleKeys: ["project_manager"], submissionSnapshot: submitted?.readinessSnapshot }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["material_director"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["contract_director"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["finance_director"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["deputy_general_manager"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["chairman", "general_manager"] })
      ]);
      installed = false;
      await server.store.prisma.projectParticipatingCompany.update({ where: { id: participation.id }, data: { endedAt: new Date("2026-01-02T00:00:00.000Z") } });
      expect(await (await readReceipt()).json()).toMatchObject({ status: "submitted", result });
      expect(await (await submit()).json()).toEqual(result);
      expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(1);
      expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.approval.submit" } })).toBe(1);
      expect(await server.store.prisma.contractSealTask.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
      expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
      installed = true;
      await server.store.prisma.projectParticipatingCompany.update({ where: { id: participation.id }, data: { endedAt: null } });
      const contractUrl = `${await server.app.getUrl()}/contracts/${draft.version.id}`;
      const coordinate = async (roundId: string, index: number) => {
        const current = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
        const approval = await server.store.prisma.approvalInstance.findUnique({ where: { id: roundId } });
        return { expectedContractUpdatedAt: current!.updatedAt, expectedApprovalInstanceId: roundId, expectedNodeIndex: index, expectedApprovalUpdatedAt: approval!.updatedAt };
      };
      const review = (coordinates: Awaited<ReturnType<typeof coordinate>>, actor: string) => fetch(`${contractUrl}/approval`, {
        method: "POST", headers: { ...draft.headers, authorization: `Bearer ${tokens.get(actor)}` },
        body: JSON.stringify({ decision: "approve", ...coordinates })
      });
      const withdraw = (coordinates: Awaited<ReturnType<typeof coordinate>>) => fetch(`${contractUrl}/approval-withdrawal`, {
        method: "POST", headers: draft.headers, body: JSON.stringify(coordinates)
      });
      const firstReviewBefore = await coordinate(result.approvalInstanceId, 0);
      const withdrawal = await withdraw(firstReviewBefore);
      expect({ status: withdrawal.status, body: await withdrawal.json() }).toMatchObject({ status: 201, body: { status: "draft" } });
      const withdrawnVersion = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      expect(withdrawnVersion).toMatchObject({
        status: "draft", firstSubmittedAt: submitted!.firstSubmittedAt, signingSubjectType: "upward",
        companyEntityVersionId: companyVersionId, affiliateBusinessPartyVersionId: enterpriseVersionId
      });
      const withdrawnRound = await server.store.prisma.approvalInstance.findUnique({ where: { id: result.approvalInstanceId } });
      expect(withdrawnRound).toMatchObject({ status: "withdrawn", frozenNodes: [
        expect.objectContaining({ submissionSnapshot: submitted!.readinessSnapshot, approvedRoleKeys: [] }),
        expect.objectContaining({ approvedRoleKeys: [] }),
        expect.objectContaining({ approvedRoleKeys: [] }), expect.objectContaining({ approvedRoleKeys: [] }), expect.objectContaining({ approvedRoleKeys: [] }), expect.objectContaining({ approvedRoleKeys: [] })
      ] });
      expect([403, 409]).toContain((await review(firstReviewBefore, "manager")).status);
      expect(await (await readReceipt()).json()).toMatchObject({ status: "submitted", result });

      const editable = await fetch(`${draft.base}/document-body`, { headers: draft.headers }).then(response => response.json()) as Body;
      const clause = editable.blocks.find(block => block.text.startsWith("手工条款："))!;
      await save({ protocolVersion: 1, layoutTemplateVersionId: layout.id, sourceSha256: layout.sha256,
        edits: [{ positionId: clause.id, text: "手工条款：对上合同撤回后修改，原轮签字不转移。" }], additions: [] });
      const revised = (await workbench()).version;
      expect(revised.documentContentFingerprint).not.toBe(input.documentContentFingerprint);
      expect((await submit({ ...input, idempotencyKey: randomUUID() })).status).toBe(409);
      const revisedQueue = await fetch(`${draft.base}/preview-generation`, { method: "POST", headers: draft.headers, body: JSON.stringify({ sourceRevision: revised.draftRevision }) });
      const revisedQueued = await revisedQueue.json();
      expect({ status: revisedQueue.status, revisedQueued }).toMatchObject({ status: 201, revisedQueued: { generationId: expect.any(String) } });
      const revisedWord = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("synthetic revised upward Word")]);
      const revisedPdf = buildSyntheticPdf("synthetic revised upward PDF");
      const revisedWordFile = await server.files.uploadPrivateFile({ originalName: "合成修订正文.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: revisedWord, sizeBytes: revisedWord.length, uploadedByUserId: "staff" });
      const revisedPdfFile = await server.files.uploadPrivateFile({ originalName: "合成修订正文.pdf", mimeType: "application/pdf", buffer: revisedPdf, sizeBytes: revisedPdf.length, uploadedByUserId: "staff" });
      await server.store.prisma.contractGeneratedDocument.update({ where: { id: revisedQueued.generationId }, data: { status: "success", docxFileId: revisedWordFile.id, pdfFileId: revisedPdfFile.id } });
      const secondInput = { ...input, idempotencyKey: randomUUID(), expectedRevision: revised.draftRevision, documentContentRevision: revised.documentContentRevision,
        documentContentFingerprint: revised.documentContentFingerprint, generatedDocumentId: revisedQueued.generationId };
      completionInstalled = true;
      archiveTransitionInstalled = true;
      archiveTransitionExact = false;
      expect((await submit(secondInput)).status).toBe(503);
      expect(await (await readReceipt(secondInput.idempotencyKey)).json()).toEqual({ status: "unknown" });
      expect((await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))!.status).toBe("draft");
      archiveTransitionExact = true;
      const second = await submit(secondInput);
      const secondResult = await second.json();
      expect({ status: second.status, body: secondResult }).toMatchObject({ status: 201, body: { status: "in_approval", formalCode: result.formalCode } });
      const secondRoundId = secondResult.approvalInstanceId as string;
      expect(secondRoundId).not.toBe(result.approvalInstanceId);
      expect((await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))!.firstSubmittedAt).toEqual(submitted!.firstSubmittedAt);
      const secondRound = await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRoundId } });
      expect(secondRound).toMatchObject({ status: "in_progress" });
      expect((secondRound!.frozenNodes as Array<Prisma.JsonObject>).map(node => node.approvedRoleKeys)).toEqual([[], [], [], [], [], []]);
      expect([403, 409]).toContain((await review(firstReviewBefore, "manager")).status);
      expect(await server.store.prisma.approvalActionLog.count({ where: { approvalInstanceId: secondRoundId, action: "approve" } })).toBe(0);

      for (const duty of duties.slice(0, 5)) {
        const reviewed = await review(await coordinate(secondRoundId, duty.index), duty.actor);
        expect({ status: reviewed.status, body: await reviewed.json() }).toMatchObject({ status: 201, body: { status: "in_approval" } });
        if (duty.index === 0) {
          const blockedWithdrawal = await withdraw(await coordinate(secondRoundId, 1));
          expect({ status: blockedWithdrawal.status, body: await blockedWithdrawal.json() }).toMatchObject({
            status: 409,
            body: { message: "已有审批人同意，当前不可自行撤回，请联系后续审批人退回" }
          });
        }
        expect(await server.store.prisma.contractSealTask.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
      }
      const fifth = duties[5];
      const fifthCoordinates = await coordinate(secondRoundId, fifth.index);
      const assertNoHandoff = async () => {
        expect(await coordinate(secondRoundId, fifth.index)).toEqual(fifthCoordinates);
        expect((await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))!.status).toBe("in_approval");
        expect((await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRoundId } }))!.status).toBe("in_progress");
        expect(await server.store.prisma.approvalActionLog.count({ where: { approvalInstanceId: secondRoundId, action: "approve" } })).toBe(5);
        expect(await server.store.prisma.contractSealTask.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
        expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal_task.create" } })).toBe(0);
      };

      successorReads = 0;
      expect((await review(fifthCoordinates, fifth.actor)).status).toBe(503);
      expect(successorReads).toBe(1);
      await assertNoHandoff();

      sealHandoffEnabled = true;
      sealHandoffDrifts = true;
      successorReads = 0;
      expect((await review(fifthCoordinates, fifth.actor)).status).toBe(503);
      expect(successorReads).toBe(2);
      await assertNoHandoff();

      sealHandoffDrifts = false;
      const completed = await review(fifthCoordinates, fifth.actor);
      expect({ status: completed.status, body: await completed.json() }).toMatchObject({ status: 201, body: { status: "approved_pending_seal", approvalInstanceId: secondRoundId } });
      expect((await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))!.status).toBe("approved_pending_seal");
      expect((await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRoundId } }))!.status).toBe("approved");
      const [handoff] = await server.store.prisma.contractSealTask.findMany({ where: { contractVersionId: draft.version.id } });
      const lastApproval = await server.store.prisma.approvalActionLog.findFirst({ where: { approvalInstanceId: secondRoundId, action: "approve", approvedRoleKey: "general_manager" } });
      expect(lastApproval).toMatchObject({ actorUserId: fifth.actor, createdAt: expect.any(Date) });
      expect(handoff).toMatchObject({ approvalInstanceId: secondRoundId, handlerUserId: "staff", status: "in_seal",
        approvedByUserId: fifth.actor, approvedAt: lastApproval!.createdAt });
      expect((await server.store.prisma.auditLog.findFirst({ where: { businessId: draft.version.id, action: "contract.seal_task.create" } }))!.metadata)
        .toMatchObject({ approvalInstanceId: secondRoundId, sealTaskId: handoff.id, handlerUserId: "staff",
          internalApprovalActionId: lastApproval!.id, internalApproverUserId: fifth.actor });

      expect([403, 409]).toContain((await review(fifthCoordinates, fifth.actor)).status);
      expect([403, 409]).toContain((await review(firstReviewBefore, "director")).status);
      expect((await withdraw(await coordinate(secondRoundId, 6))).status).toBe(409);
      expect(await server.store.prisma.contractSealTask.count({ where: { contractVersionId: draft.version.id } })).toBe(1);
      expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal_task.create" } })).toBe(1);
      expect(await server.store.prisma.approvalActionLog.count({ where: { approvalInstanceId: secondRoundId, action: "approve" } })).toBe(6);
      expect(await (await readReceipt()).json()).toMatchObject({ status: "submitted", result, intent: { documentContentFingerprint: input.documentContentFingerprint } });
      expect(await (await readReceipt(secondInput.idempotencyKey)).json()).toMatchObject({ status: "submitted", result: secondResult, intent: { documentContentFingerprint: secondInput.documentContentFingerprint } });
      expect(await (await submit()).json()).toEqual(result);
      expect(await (await submit(secondInput)).json()).toEqual(secondResult);
      expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(2);

      await server.store.prisma.position.upsert({ where: { id: "comprehensive_director" }, create: { id: "comprehensive_director", key: "comprehensive_director" }, update: {} });
      await server.store.prisma.userPosition.create({ data: { userId: "director", positionId: "comprehensive_director", projectId: null } });
      const director = await loginTemplateActor(server, "director");
      const technical = await loginTemplateActor(server, "technical");
      const sealInput = { expectedApprovalInstanceId: secondRoundId, expectedSealTaskId: String(handoff.id),
        documentContentRevision: revised.documentContentRevision, documentContentFingerprint: revised.documentContentFingerprint, confirmed: true };
      const confirmSeal = (token: string, patch: object = {}) => fetch(`${contractUrl}/seal-confirmation`, {
        method: "POST", headers: { ...draft.headers, authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...sealInput, ...patch })
      });
      await assertGeneratedSealWorkItemBlocked(server, draft, director, "seal");
      await assertGeneratedSealWorkItemHidden(server, draft, tokens.get("finance")!);
      expect((await confirmSeal(director, { expectedApprovalInstanceId: result.approvalInstanceId })).status).toBe(409);
      expect((await confirmSeal(tokens.get("finance")!)).status).toBe(403);
      expect((await confirmSeal(technical)).status).toBe(403);
      const sealDenied = await confirmSeal(director);
      expect({ status: sealDenied.status, body: await sealDenied.json() }).toMatchObject({ status: 503, body: { message: expect.stringContaining("盖章交接资格尚未就绪") } });
      expect((await server.store.prisma.contractSealTask.findUnique({ where: { id: handoff.id } }))!.status).toBe("in_seal");
      expect((await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))!.status).toBe("approved_pending_seal");
      expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal.complete" } })).toBe(0);
      expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
      expect(await server.store.prisma.operatingFact.count({ where: { projectId: draft.projectId } })).toBe(0);
      expect(await server.store.prisma.operatingImpactEntry.count({ where: { projectId: draft.projectId } })).toBe(0);
      const detail = await fetch(`${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, {
        headers: { ...draft.headers, authorization: `Bearer ${director}` }
      });
      expect({ status: detail.status, body: await detail.json() }).toMatchObject({ status: 200, body: { v2Lifecycle: {
        status: "unavailable", webWriteReleased: false, sealAction: { eligible: false, enabled: false }, archiveAction: { eligible: false, enabled: false }
      } } });
      const archiveInstallation = jest.spyOn(generatedArchiveInstallation, "readGeneratedArchiveSealAuthority")
        .mockImplementation(async (transaction, scope) => ({ transaction, scope, installation: {
          databaseOid: "13000", namespaceOid: "2200", currentRoleOid: "7001", sessionRoleOid: "7001",
          archiveWriterOid: "43001", signedFileAuthorityOid: "43002", archiveReceiptReaderOid: "43003",
          operatingAuthorityOid: "43004", backendPid: 71301, transactionId: "500004"
        } }));
      const assertCompletionDenied = async () => {
        expect((await confirmSeal(director)).status).toBe(503);
        expect((await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))!.status)
          .toBe("approved_pending_seal");
        expect((await server.store.prisma.contractSealTask.findUnique({ where: { id: handoff.id } }))!.status).toBe("in_seal");
        expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal.complete" } })).toBe(0);
        expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.archive_task.create" } })).toBe(0);
      };
      try {
        completionInstalled = false;
        await assertCompletionDenied();
        completionInstalled = true;
        completionExact = false;
        await assertCompletionDenied();
        completionExact = true;
        completionReads = 0;
        completionDrifts = true;
        await assertCompletionDenied();
        expect(completionReads).toBe(2);
        completionDrifts = false;
      } finally { archiveInstallation.mockRestore(); }
      await exerciseGeneratedSealConfirmation({ server, draft, director, confirmSeal, sealInput,
        archiveSource: { relationship: "upward", generatedDocumentId: secondInput.generatedDocumentId, signingIdentity: {
          relationship: "upward", company: { id: companyVersionId, roleKey: "party_a" },
          enterprise: { assignmentId: assignment.id, businessPartyVersionId: enterpriseVersionId, roleKey: "party_b" }
        } }, expectedRoundCount: 2, preparationEnabled: true });
    } finally { await server.app.close(); }
  });

  it.each([
    ["party_a", "party_b", false, true],
    ["party_b", "party_a", true, false],
    ["party_b", "party_a", true, true]
  ] as const)("表外生成审批冻结当前项目施工企业 %s 和下游 %s，当单录入=%s，归档存储可用=%s",
  async (enterpriseRole, downstreamRole, inlineDownstream, preparationEnabled) => {
    const server = await createTemplateTestServer({ draftWorkbench: true, generatedArchivePreparation: preparationEnabled, dutyNotifications: true });
    try {
      const layout = await confirmedBodyLayout(server);
      const draft = await createTask09Draft(server, "capped", "material_purchase", "outside");
      await server.store.prisma.projectMember.create({ data: { projectId: draft.projectId, userId: "staff", positionKey: "contract_staff" } });
      const enterpriseId = randomUUID(), enterpriseVersionId = randomUUID(), replacementVersionId = randomUUID(), assignmentId = randomUUID();
      const downstreamId = randomUUID(), downstreamVersionId = randomUUID();
      const assignmentEffectiveFrom = "2026-01-01T08:13:20.123Z";
      for (const [id, versionId, name] of [[enterpriseId, enterpriseVersionId, "本项目施工企业"], [downstreamId, downstreamVersionId, "本合同下游单位"]]) {
        await server.store.prisma.businessParty.create({ data: { id, name, status: "active" } });
        await server.store.prisma.businessPartyVersion.create({ data: { id: versionId, businessPartyId: id, versionNo: 1, snapshot: { name } } });
      }
      await server.store.prisma.businessPartyVersion.create({ data: { id: replacementVersionId, businessPartyId: enterpriseId, versionNo: 2, snapshot: { name: "本项目施工企业" } } });
      const otherProjectId = randomUUID();
      await server.store.prisma.project.create({ data: { id: otherProjectId, code: "T12-OTHER", name: "不同项目", isActive: true } });
      await server.store.prisma.projectAffiliateAssignment.create({ data: {
        id: assignmentId, projectId: draft.projectId, businessPartyId: enterpriseId, businessPartyVersionId: enterpriseVersionId,
        affiliateNameSnapshot: "本项目施工企业", affiliateCreditCodeSnapshot: null, effectiveFrom: new Date(assignmentEffectiveFrom), endedAt: null
      } });
      const parties = [
        { roleKey: enterpriseRole, displayOrder: 0, businessPartyVersionId: enterpriseVersionId, snapshot: {} },
        { roleKey: downstreamRole, displayOrder: 0, ...(inlineDownstream ? { snapshot: { name: "本合同下游单位" } } : { businessPartyVersionId: downstreamVersionId, snapshot: {} }) }
      ];
      const workbench = () => fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(response => response.json());
      const save = async (documentBody?: object) => {
        const current = await workbench();
        const response = await fetch(draft.base, { method: "PUT", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify({
          idempotencyKey: randomUUID(), saveKind: "manual", expectedRevision: current.version.draftRevision, changedSections: ["draft", "parties"],
          draft: { numericProtocolVersion: 2, draftData: { contractName: "表外生成合成材料合同", contractBasics: { businessType: "material_purchase", relationship: "outside", amountBasis: "tax_inclusive", invoiceStatus: "pending" }, ...(documentBody ? { documentBody } : {}) }, clauses: [], pricingNature: "unit_price", amountSource: "bill_sum", layoutTemplateVersionId: layout.id, taxFacts: { invoiceType: null, taxMode: "single_rate", defaultTaxRatePercent: null, source: "contract_document" } },
          parties, bills: current.bills.map((bill: { billKey: string; revision: number }) => ({ billKey: bill.billKey, expectedRevision: bill.revision, numericProtocolVersion: 2, rows: [] })),
          paymentTerms: null, attachments: [], negotiationDocuments: { referencedGeneratedDocumentIds: [] }
        }) });
        expect({ status: response.status, body: response.status === 200 ? null : await response.json() }).toEqual({ status: 200, body: null });
      };
      await save();
      const body = await fetch(`${draft.base}/document-body`, { headers: draft.headers }).then(response => response.json()) as Body;
      const shownSlots = enterpriseRole === "party_a"
        ? ["甲方：本项目施工企业", "乙方：本合同下游单位"]
        : ["甲方：本合同下游单位", "乙方：本项目施工企业"];
      expect(body.blocks.map(block => block.text)).toEqual(expect.arrayContaining(shownSlots));
      await save({ protocolVersion: 1, layoutTemplateVersionId: layout.id, sourceSha256: layout.sha256, edits: [], additions: [] });
      const { version } = await workbench();
      // Synthetic persisted ready output, just as in the inside generated submission cases.
      const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      const docxBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("synthetic outside current Word")]);
      const pdfBytes = buildSyntheticPdf("synthetic outside current PDF");
      const docx = await server.files.uploadPrivateFile({ originalName: "合成正文.docx", mimeType: docxMime, buffer: docxBytes, sizeBytes: docxBytes.length, uploadedByUserId: "staff" });
      const pdf = await server.files.uploadPrivateFile({ originalName: "合成正文.pdf", mimeType: "application/pdf", buffer: pdfBytes, sizeBytes: pdfBytes.length, uploadedByUserId: "staff" });
      const template = await server.store.prisma.contractLayoutTemplateVersion.findUnique({ where: { id: layout.id } });
      const document = await server.store.prisma.contractGeneratedDocument.create({ data: { contractVersionId: draft.version.id, layoutTemplateVersionId: layout.id, purpose: "draft", status: "success", sourceRevision: version.draftRevision, inputSnapshot: { documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, templateFileId: template!.docxFileId, layoutSourceMapping: { sourceSha256: layout.sha256 } }, idempotencyKey: randomUUID(), docxFileId: docx.id, pdfFileId: pdf.id, engineVersion: "synthetic-task10-output", createdByUserId: "staff" } });
      const input = { expectedRevision: version.draftRevision, idempotencyKey: randomUUID(), submissionProtocolVersion: 2, documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, generatedDocumentId: document.id, sourceSha256: layout.sha256, blanksReviewed: true };
      const submit = () => fetch(`${draft.base}/submission`, { method: "POST", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify(input) });
      const readReceipt = () => fetch(`${draft.base}/submission-requests/${input.idempotencyKey}`, { headers: draft.headers });
      for (const patch of [
        { projectId: otherProjectId }, { endedAt: new Date() }, { effectiveFrom: new Date("2030-01-01T00:00:00.000Z") },
        { businessPartyVersionId: replacementVersionId }, { affiliateNameSnapshot: "派驻快照已变化" }
      ]) {
        await server.store.prisma.projectAffiliateAssignment.update({ where: { id: assignmentId }, data: patch });
        expect((await submit()).status).toBe(409);
        expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(0);
        expect(await (await readReceipt()).json()).toEqual({ status: "unknown" });
        await server.store.prisma.projectAffiliateAssignment.update({ where: { id: assignmentId }, data: {
          projectId: draft.projectId, endedAt: null, effectiveFrom: new Date(assignmentEffectiveFrom), businessPartyVersionId: enterpriseVersionId, affiliateNameSnapshot: "本项目施工企业"
        } });
      }
      const response = await submit();
      const result = await response.json();
      expect({ status: response.status, result }).toMatchObject({ status: 201, result: { contractVersionId: draft.version.id, status: "in_approval" } });
      expect(await approvalNoticeIntents(server, result.approvalInstanceId)).toEqual([]);
      const frozen = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      expect(frozen).toMatchObject({
        signingSubjectType: "affiliate", affiliateAssignmentId: assignmentId, affiliateBusinessPartyVersionId: enterpriseVersionId,
        affiliateNameSnapshot: "本项目施工企业", companyEntityVersionId: null,
        readinessSnapshot: { signingIdentity: { relationship: "outside",
          enterprise: { assignmentId, businessPartyId: enterpriseId, businessPartyVersionId: enterpriseVersionId,
            roleKey: enterpriseRole, displayOrder: 0, effectiveFrom: assignmentEffectiveFrom },
          downstream: { businessPartyId: inlineDownstream ? null : downstreamId, businessPartyVersionId: inlineDownstream ? null : downstreamVersionId, roleKey: downstreamRole, displayOrder: 0 }
        }, generatedDocumentId: document.id, documentContentFingerprint: input.documentContentFingerprint }
      });
      const rounds = await server.store.prisma.approvalInstance.findMany({ where: { businessId: draft.version.id } });
      expect(rounds).toHaveLength(1);
      expect(rounds[0].frozenNodes).toEqual([
        expect.objectContaining({ executionMode: "serial", roleKeys: ["project_manager"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["material_director"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["contract_director"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["finance_director"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["deputy_general_manager"] }),
        expect.objectContaining({ executionMode: "serial", roleKeys: ["chairman", "general_manager"] })
      ]);
      const receipt = await readReceipt();
      expect({ status: receipt.status, body: await receipt.json() }).toMatchObject({ status: 200, body: { status: "submitted", result } });
      expect(await (await submit()).json()).toEqual(result);
      expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(1);
      expect(await server.store.prisma.contractSealTask.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
      expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);

      const contractUrl = `${await server.app.getUrl()}/contracts/${draft.version.id}`;
      const duties = [
        { actor: "manager", role: "project_manager", projectId: draft.projectId },
        { actor: "employee", role: "material_director", projectId: null },
        { actor: "director", role: "contract_director", projectId: null },
        { actor: "finance", role: "finance_director", projectId: null },
        { actor: "employee", role: "deputy_general_manager", projectId: null },
        { actor: "employee", role: "general_manager", projectId: null }
      ];
      const signatureBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9e0AAAAASUVORK5CYII=", "base64");
      const tokens = new Map<string, string>();
      for (const [index, duty] of duties.entries()) {
        await server.store.prisma.position.upsert({ where: { id: duty.role }, create: { id: duty.role, key: duty.role }, update: {} });
        if (duty.role !== "contract_director") {
          await server.store.prisma.userPosition.create({ data: { userId: duty.actor, positionId: duty.role, projectId: duty.projectId } });
        }
        if (!tokens.has(duty.actor)) {
          const signature = await server.files.uploadPrivateFile({ originalName: "合成审批签字.png", mimeType: "image/png", sizeBytes: signatureBytes.length, buffer: signatureBytes, uploadedByUserId: duty.actor });
          await server.store.prisma.handwrittenSignatureVersion.create({ data: { userId: duty.actor, source: "canvas", fileId: signature.id, contentSha256: createHash("sha256").update(signatureBytes).digest("hex") } });
          tokens.set(duty.actor, await loginTemplateActor(server, duty.actor));
        }
        const current = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
        const round = await server.store.prisma.approvalInstance.findUnique({ where: { id: result.approvalInstanceId } });
        const approval = await fetch(`${contractUrl}/approval`, {
          method: "POST", headers: { ...draft.headers, authorization: `Bearer ${tokens.get(duty.actor)}` },
          body: JSON.stringify({ decision: "approve", expectedContractUpdatedAt: current!.updatedAt,
            expectedApprovalInstanceId: round!.id, expectedApprovalUpdatedAt: round!.updatedAt, expectedNodeIndex: index })
        });
        expect({ status: approval.status, body: await approval.json() }).toMatchObject({ status: 201, body: { status: index === 5 ? "approved_pending_seal" : "in_approval" } });
      }
      const tasks = await server.store.prisma.contractSealTask.findMany({ where: { contractVersionId: draft.version.id } });
      expect(tasks).toEqual([expect.objectContaining({ status: "in_seal", handlerUserId: "staff", approvalInstanceId: result.approvalInstanceId })]);
      await server.store.prisma.position.upsert({ where: { id: "comprehensive_director" }, create: { id: "comprehensive_director", key: "comprehensive_director" }, update: {} });
      await server.store.prisma.userPosition.create({ data: { userId: "director", positionId: "comprehensive_director", projectId: null } });
      const director = await loginTemplateActor(server, "director");
      const sealInput = { expectedApprovalInstanceId: result.approvalInstanceId, expectedSealTaskId: String(tasks[0].id),
        documentContentRevision: input.documentContentRevision, documentContentFingerprint: input.documentContentFingerprint, confirmed: true };
      const confirmSeal = (token: string, patch: object = {}) => fetch(`${contractUrl}/seal-confirmation`, {
        method: "POST", headers: { ...draft.headers, authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...sealInput, ...patch })
      });
      await assertGeneratedSealWorkItemBlocked(server, draft, director, "seal");
      await assertGeneratedSealWorkItemHidden(server, draft, tokens.get("finance")!);
      if (!inlineDownstream) {
        await server.store.prisma.contractVersion.update({ where: { id: draft.version.id }, data: { signingSubjectType: "our_company" } });
        await assertGeneratedSealWorkItemBlocked(server, draft, director, "seal");
        await server.store.prisma.contractVersion.update({ where: { id: draft.version.id }, data: { signingSubjectType: "affiliate" } });
      }
      const sealDenied = await confirmSeal(director);
      expect({ status: sealDenied.status, body: await sealDenied.json() }).toMatchObject({ status: 503, body: { message: expect.stringContaining("盖章交接资格尚未就绪") } });
      expect((await server.store.prisma.contractSealTask.findUnique({ where: { id: tasks[0].id } }))!.status).toBe("in_seal");
      expect((await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))!.status).toBe("approved_pending_seal");
      expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal.complete" } })).toBe(0);
      await exerciseGeneratedSealConfirmation({ server, draft, director, confirmSeal, sealInput,
        archiveSource: { relationship: "outside", generatedDocumentId: document.id, signingIdentity: {
          relationship: "outside", enterprise: { assignmentId, businessPartyVersionId: enterpriseVersionId, roleKey: enterpriseRole },
          downstream: { roleKey: downstreamRole, businessPartyVersionId: inlineDownstream ? null : downstreamVersionId }
        } }, expectedRoundCount: 1, preparationEnabled });
    } finally { await server.app.close(); }
  });

  it.each([
    ["北京凌晨开始当日可提交", "2026-11-09T00:30:00+08:00", "2026-11-09", null, 201],
    ["北京凌晨停止当日不可提交", "2026-11-09T00:30:00+08:00", "2026-11-08", "2026-11-09", 400],
    ["北京普通时段开始当日可提交", "2026-11-09T13:30:00+08:00", "2026-11-09", null, 201],
    ["北京普通时段停止当日不可提交", "2026-11-09T13:30:00+08:00", "2026-11-08", "2026-11-09", 400]
  ] as const)("表内初稿 %s，当前公司v2与参与加入v1分别留存", async (_label, instant, startDay, endDay, expectedStatus) => {
    jest.useFakeTimers({ doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    jest.setSystemTime(new Date(instant));
    const server = await createTemplateTestServer({ draftWorkbench: true });
    try {
      const layout = await confirmedBodyLayout(server);
      const draft = await createTask09Draft(server);
      const companyId = randomUUID(), companyVersionId = randomUUID(), joiningVersionId = randomUUID();
      await server.store.prisma.companyEntity.create({ data: { id: companyId, isActive: true, dataStatus: "complete", currentVersionNo: 2 } });
      await server.store.prisma.companyEntityVersion.create({ data: { id: companyVersionId, companyEntityId: companyId, versionNo: 2, name: "当前选择我方公司", unifiedSocialCreditCode: "91310000123456789X", registeredAddress: "合成地址" } });
      await server.store.prisma.companyEntityVersion.create({ data: { id: joiningVersionId, companyEntityId: companyId, versionNo: 1, name: "加入项目时公司名", unifiedSocialCreditCode: "91310000123456789X", registeredAddress: "加入时地址" } });
      await server.store.prisma.projectParticipatingCompany.create({ data: { projectId: draft.projectId, companyEntityId: companyId, companyEntityVersionId: joiningVersionId, effectiveFrom: new Date(`${startDay}T00:00:00.000Z`), endedAt: endDay ? new Date(`${endDay}T00:00:00.000Z`) : null } });
      const original = await fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(r => r.json());
      const saved = await fetch(draft.base, { method: "PUT", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify({
        idempotencyKey: randomUUID(), saveKind: "manual", expectedRevision: original.version.draftRevision, changedSections: ["draft", "parties"],
        draft: { numericProtocolVersion: 2, companyEntityId: companyId, draftData: { contractName: "表内正式主体合成合同", contractBasics: { businessType: "material_purchase", relationship: "inside", amountBasis: "tax_inclusive", invoiceStatus: "pending" } }, clauses: [], pricingNature: "unit_price", amountSource: "bill_sum", layoutTemplateVersionId: layout.id, taxFacts: { invoiceType: null, taxMode: "single_rate", defaultTaxRatePercent: null, source: "contract_document" } },
        parties: [{ roleKey: "party_b", displayOrder: 0, snapshot: { name: "当单相对方" } }], bills: original.bills.map((b: { billKey: string; revision: number }) => ({ billKey: b.billKey, expectedRevision: b.revision, numericProtocolVersion: 2, rows: [] })), paymentTerms: null, attachments: [], negotiationDocuments: { referencedGeneratedDocumentIds: [] }
      }) });
      const saveResult = await saved.json();
      expect({ status: saved.status, body: saved.status === 200 ? null : saveResult }).toEqual({ status: 200, body: null });
      const body = await fetch(`${draft.base}/document-body`, { headers: draft.headers }).then(r => r.json()) as Body;
      expect(body.sourceSha256).toBe(layout.sha256);
      expect(body.blocks.map(block => block.text)).toContain("甲方：当前选择我方公司");
      expect((await saveBody(draft, { protocolVersion: 1, layoutTemplateVersionId: layout.id, sourceSha256: layout.sha256, edits: [], additions: [] })).status).toBe(200);
      const workbench = await fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(r => r.json());
      const version = workbench.version;
      // Synthetic persisted ready output from the separately tested Task10 producer.
      // This test does not claim native Word/PDF rendering or real database commits.
      const currentDocxBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("synthetic current Word")]);
      const currentPdfBytes = buildSyntheticPdf("synthetic current PDF");
      const docx = await server.files.uploadPrivateFile({ originalName: "当前合成正文.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: currentDocxBytes, sizeBytes: currentDocxBytes.length, uploadedByUserId: "staff" });
      const pdf = await server.files.uploadPrivateFile({ originalName: "当前合成正文.pdf", mimeType: "application/pdf", buffer: currentPdfBytes, sizeBytes: currentPdfBytes.length, uploadedByUserId: "staff" });
      const document = await server.store.prisma.contractGeneratedDocument.create({ data: { contractVersionId: draft.version.id, layoutTemplateVersionId: layout.id, purpose: "draft", status: "success", sourceRevision: version.draftRevision, inputSnapshot: { documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, templateFileId: (await server.store.prisma.contractLayoutTemplateVersion.findUnique({ where: { id: layout.id } }))!.docxFileId, layoutSourceMapping: { sourceSha256: layout.sha256 } }, idempotencyKey: randomUUID(), docxFileId: docx.id, pdfFileId: pdf.id, engineVersion: "synthetic-task10-output", createdByUserId: "staff" } });
      const input = { expectedRevision: version.draftRevision, idempotencyKey: randomUUID(), submissionProtocolVersion: 2, documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, generatedDocumentId: document.id, sourceSha256: layout.sha256, blanksReviewed: true };
      const submitCurrent = () => fetch(`${draft.base}/submission`, { method: "POST", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify(input) });
      await server.store.prisma.companyEntity.update({ where: { id: companyId }, data: { currentVersionNo: 3 } });
      expect((await submitCurrent()).status).toBe(409);
      await server.store.prisma.companyEntity.update({ where: { id: companyId }, data: { currentVersionNo: 2, isActive: false } });
      expect((await submitCurrent()).status).toBe(409);
      await server.store.prisma.companyEntity.update({ where: { id: companyId }, data: { isActive: true } });
      expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(0);
      const response = await fetch(`${draft.base}/submission`, { method: "POST", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify(input) });
      const result = await response.json();
      expect({ status: response.status, body: expectedStatus === 400 ? null : result }).toMatchObject({ status: expectedStatus, body: expectedStatus === 400 ? null : { status: "in_approval" } });
      if (expectedStatus === 400) {
        expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(0);
        return;
      }
      const submitted = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      expect(submitted).toMatchObject({ signingSubjectType: "our_company", companyEntityIdSnapshot: companyId, companyEntityVersionId: companyVersionId, companyEntityNameSnapshot: "当前选择我方公司", amountYuan: null, documentContentRevision: input.documentContentRevision, documentContentFingerprint: input.documentContentFingerprint });
      expect((await server.store.prisma.projectParticipatingCompany.findFirst({ where: { projectId: draft.projectId } }))!.companyEntityVersionId).toBe(joiningVersionId);
      expect(submitted!.readinessSnapshot).toMatchObject({ signingIdentity: { occurredAt: new Date(instant).toISOString(), roleSource: "document_company_selection_party_a", company: { id: companyVersionId, roleKey: "party_a" } }, versionFacts: { signingSubjectType: "our_company", companyEntityVersionId: companyVersionId } });
    } finally { try { await server.app.close(); } finally { jest.useRealTimers(); } }
  });
  it("改选真实公司即使名称相同也更新正文修订及指纹，旧提交坐标不能冻结新主体", async () => {
    const server = await createTemplateTestServer({ draftWorkbench: true });
    try {
      const layout = await confirmedBodyLayout(server), draft = await createTask09Draft(server);
      expect((await saveInsideTask12Draft(server, draft, "material_purchase", layout.id)).status).toBe(200);
      const before = await fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(r => r.json());
      expect((await saveInsideTask12Draft(server, draft, "material_purchase", layout.id)).status).toBe(200);
      const after = await fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(r => r.json());
      expect(after.version.draftData.companyEntitySelection.name).toBe(before.version.draftData.companyEntitySelection.name);
      expect(after.version.draftData.companyEntitySelection.versionId).not.toBe(before.version.draftData.companyEntitySelection.versionId);
      expect(after.version.documentContentRevision).toBeGreaterThan(before.version.documentContentRevision);
      expect(after.version.documentContentFingerprint).not.toBe(before.version.documentContentFingerprint);
      const stale = await fetch(`${draft.base}/submission`, { method: "POST", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify({ expectedRevision: before.version.draftRevision, idempotencyKey: randomUUID(), submissionProtocolVersion: 2, documentContentRevision: before.version.documentContentRevision, documentContentFingerprint: before.version.documentContentFingerprint, generatedDocumentId: randomUUID(), sourceSha256: layout.sha256, blanksReviewed: true }) });
      expect(stale.status).toBe(409);
      expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(0);
    } finally { await server.app.close(); }
  });
  it.each([
    ["material_purchase", "material_director", false, null, "project_staff", null, "lifecycle"],
    ["material_purchase", "material_director", false, null, "handler_director", null, "lifecycle"],
    ["material_purchase", "material_director", true, null, "project_staff", null, "lifecycle"],
    ["material_purchase", "material_director", true, null, "project_staff", "100.0054", "lifecycle"],
    ["material_purchase", "material_director", true, null, "project_staff", "0.0000", "lifecycle"],
    ["material_purchase", "material_director", true, "2026-11-09T00:30:00+08:00", "project_staff", null, "lifecycle"],
    ["material_purchase", "material_director", true, "2026-11-08T23:30:00+08:00", "project_staff", null, "lifecycle"],
    ["other", "comprehensive_director", false, null, "project_staff", null, "lifecycle"],
    ["other", "comprehensive_director", true, null, "project_staff", null, "lifecycle"],
    ["material_purchase", "material_director", false, null, "project_staff", null, "allRoles"],
    ["equipment_rental", "material_director", false, null, "project_staff", null, "allRoles"],
    ["labor_subcontract", "engineering_director", false, null, "project_staff", null, "allRoles"],
    ["professional_subcontract", "engineering_director", false, null, "project_staff", null, "allRoles"],
    ["other", "comprehensive_director", false, null, "project_staff", null, "allRoles"],
    ["material_purchase", "material_director", false, null, "project_staff", null, "rotatedDuty"],
    ["material_purchase", "material_director", false, null, "project_staff", null, "scopedDuty"],
    ["material_purchase", "material_director", false, null, "project_staff", null, "sameDuty"],
    ["material_purchase", "material_director", false, null, "project_staff", null, "terminalRace"],
    ["material_purchase", "material_director", false, null, "project_staff", null, "rejectedThenLate"],
    ["material_purchase", "material_director", false, null, "project_staff", null, "rejectLifecycle"],
  ] as const)("%s %s 经营启用=%s，时刻=%s，原经办=%s，原金额=%s 场景=%s 空位已确认后冻结当前资料并创建五职责并联轮次，重放原结果", async (contractType, firstDutyRole, operatingEnabled, archiveInstant, handlerRole, sourceAmount, scenario) => {
    const parallelRace = scenario !== "lifecycle" && scenario !== "rejectLifecycle";
    const verifyGeneratedApprovalPdf = !parallelRace && contractType === "material_purchase" && !operatingEnabled && handlerRole === "project_staff";
    const verifyDutyNotices = scenario === "allRoles" && contractType === "material_purchase";
    const server = await createTemplateTestServer({ draftWorkbench: true, generatedApprovalPdf: verifyGeneratedApprovalPdf, dutyNotifications: verifyDutyNotices });
    const previousWriteSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    if (operatingEnabled) process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "synthetic-source-only-writer-token";
    try {
      const layout = await confirmedBodyLayout(server, undefined, undefined, contractType);
      const draft = await createTask09Draft(server, "capped", contractType);
      const staffMembership = await server.store.prisma.projectMember.create({ data: { projectId: draft.projectId, userId: "staff", positionKey: "contract_staff" } });
      const initialSave = await saveInsideTask12Draft(server, draft, contractType, layout.id, contractType === "material_purchase");
      expect({ status: initialSave.status, error: initialSave.status === 200 ? null : await initialSave.json() }).toEqual({ status: 200, error: null });
      const selectedParty = await server.store.prisma.contractPartySnapshot.findFirst({ where: { contractVersionId: draft.version.id, roleKey: "party_b" } });
      const selectedPartyVersionId = typeof selectedParty?.businessPartyVersionId === "string" ? selectedParty.businessPartyVersionId : undefined;
      const billRows: Array<Record<string, unknown>> = sourceAmount === null ? [] : [{ clientRowKey: "task12-known-four-decimal", sortOrder: 0, itemName: "真实保存的四位元材料", unit: "吨", quantity: "1", unitPrice: sourceAmount, customData: {} }];
      const saveTask12Body = (value: unknown) => saveBody(draft, value, undefined, billRows, undefined, undefined, selectedPartyVersionId, null);
      const body = await fetch(`${draft.base}/document-body`, { headers: draft.headers }).then(r => r.json()) as Body;
      expect(body.sourceSha256).toBe(layout.sha256);
      expect((await saveTask12Body( { protocolVersion: 1, layoutTemplateVersionId: layout.id, sourceSha256: layout.sha256, edits: [], additions: [] })).status).toBe(200);
      const workbench = await fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(r => r.json());
      const version = workbench.version;
      expect(version.amountYuan).toBe(sourceAmount);
      expect(version.defaultTaxRatePercent).toBeNull();
      // Synthetic persisted ready output from the separately tested Task10 producer.
      // This test does not claim native Word/PDF rendering or real database commits.
      const currentDocxBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("synthetic current Word")]);
      const currentPdfBytes = buildSyntheticPdf("synthetic current PDF");
      const docx = await server.files.uploadPrivateFile({ originalName: "当前合成正文.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: currentDocxBytes, sizeBytes: currentDocxBytes.length, uploadedByUserId: "staff" });
      const pdf = await server.files.uploadPrivateFile({ originalName: "当前合成正文.pdf", mimeType: "application/pdf", buffer: currentPdfBytes, sizeBytes: currentPdfBytes.length, uploadedByUserId: "staff" });
      const document = await server.store.prisma.contractGeneratedDocument.create({ data: { contractVersionId: draft.version.id, layoutTemplateVersionId: layout.id, purpose: "draft", status: "success", sourceRevision: version.draftRevision, inputSnapshot: { documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, templateFileId: (await server.store.prisma.contractLayoutTemplateVersion.findUnique({ where: { id: layout.id } }))!.docxFileId, layoutSourceMapping: { sourceSha256: layout.sha256 } }, idempotencyKey: randomUUID(), docxFileId: docx.id, pdfFileId: pdf.id, engineVersion: "synthetic-task10-output", createdByUserId: "staff" } });
      const input = { expectedRevision: version.draftRevision, idempotencyKey: randomUUID(), submissionProtocolVersion: 2, documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, generatedDocumentId: document.id, sourceSha256: layout.sha256, blanksReviewed: true };
      const rawSubmit = (body: unknown, headers = draft.headers) => fetch(`${draft.base}/submission`, { method: "POST", headers: { ...headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify(body) });
      const obsoleteSubmission = await rawSubmit({ expectedRevision: input.expectedRevision, idempotencyKey: randomUUID() });
      expect({ status: obsoleteSubmission.status, body: await obsoleteSubmission.json() }).toMatchObject({
        status: 410, body: { code: "OLD_WRITE_ENTRY_RETIRED" }
      });
      expect((await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval-submission`, { method: "POST", headers: draft.headers, body: "{}" })).status).toBe(404);
      for (const changed of [{ blanksReviewed: false }, { expectedRevision: input.expectedRevision - 1 }, { documentContentRevision: input.documentContentRevision + 1 }, { documentContentFingerprint: "f".repeat(64) }, { sourceSha256: "f".repeat(64) }, { generatedDocumentId: randomUUID() }]) {
        expect((await rawSubmit({ ...input, ...changed })).status).toBe(409);
        expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(0);
      }
      const director = await loginTemplateActor(server, "director");
      expect((await rawSubmit(input, { ...draft.headers, authorization: `Bearer ${director}` })).status).toBe(403);
      await server.store.prisma.fileObject.update({ where: { id: pdf.id }, data: { contentSha256: "f".repeat(64) } });
      expect((await rawSubmit(input)).status).toBe(409);
      await server.store.prisma.fileObject.update({ where: { id: pdf.id }, data: { contentSha256: createHash("sha256").update(currentPdfBytes).digest("hex") } });
      const submit = () => fetch(`${draft.base}/submission`, { method: "POST", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify(input) });
      const signatureBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9e0AAAAASUVORK5CYII=", "base64");
      const duties = [
          { index: 0, actor: "manager", role: "project_manager", projectId: draft.projectId },
          { index: 1, actor: "employee", role: firstDutyRole, projectId: firstDutyRole === "engineering_director" ? draft.projectId : null },
          { index: 2, actor: "director", role: "contract_director", projectId: null },
          { index: 3, actor: "finance", role: "finance_director", projectId: null },
          { index: 4, actor: "deputy", role: "deputy_general_manager", projectId: null },
          { index: 5, actor: "staff", role: "general_manager", projectId: null }
      ];
      if (parallelRace) {
        for (const duty of duties) {
          await server.store.prisma.position.upsert({ where: { id: duty.role }, create: { id: duty.role, key: duty.role }, update: {} });
          if (duty.actor !== "director") await server.store.prisma.userPosition.create({
            data: { userId: duty.actor, positionId: duty.role, projectId: duty.projectId }
          });
          const file = await server.files.uploadPrivateFile({ originalName: "合成并联审批签字.png", mimeType: "image/png",
            buffer: signatureBytes, sizeBytes: signatureBytes.length, uploadedByUserId: duty.actor });
          await server.store.prisma.handwrittenSignatureVersion.create({ data: { userId: duty.actor, source: "canvas",
            fileId: file.id, contentSha256: createHash("sha256").update(signatureBytes).digest("hex") } });
        }
        if (scenario === "sameDuty" || scenario === "terminalRace" || scenario === "rejectedThenLate") {
          const extra = scenario === "sameDuty"
            ? { actor: "finance", role: "contract_director" }
            : { actor: "employee", role: "general_manager" };
          await server.store.prisma.userPosition.create({ data: { userId: extra.actor, positionId: extra.role, projectId: null } });
        }
      }
      if (verifyDutyNotices) {
        expect(await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))
          .toMatchObject({ signingSubjectType: "draft_unconfirmed" });
      }
      let response: Response;
      if (contractType === "other") {
        const store = server.store.prisma;
        const receipts = store.contractDraftSubmissionRequest;
        const auditCount = await store.auditLog.count();
        const submitAfterCollision = async (
          key: string,
          target: string[],
          prepareWinner?: (receipt: Record<string, unknown>) => Promise<() => Promise<void>>
        ) => {
          const collision = new Prisma.PrismaClientKnownRequestError("合成唯一约束冲突", {
            code: "P2002", clientVersion: "synthetic", meta: { modelName: "ContractDraftSubmissionRequest", target }
          });
          const transaction = store.$transaction;
          let commitWinner: (() => Promise<void>) | undefined;
          const receiptWrite = jest.spyOn(receipts, "create").mockImplementationOnce(async ({ data }) => {
            commitWinner = await prepareWinner?.(data);
            throw collision;
          });
          // The synthetic store serializes transactions. The winning row becomes
          // visible only after the losing transaction has rolled back.
          const transactions = jest.spyOn(store, "$transaction").mockImplementation(async work => {
            try { return await transaction(work); }
            catch (error) {
              const commit = commitWinner;
              commitWinner = undefined;
              await commit?.();
              throw error;
            }
          });
          try {
            return await rawSubmit({ ...input, idempotencyKey: key });
          } finally {
            transactions.mockRestore();
            receiptWrite.mockRestore();
          }
        };
        const foreignKey = randomUUID();
        const foreign = await submitAfterCollision(foreignKey, ["idempotencyKey"], async data => async () => {
          await receipts.create({ data: { ...data, contractVersionId: randomUUID(), applicantUserId: "other-originator",
            requestSha256: "0".repeat(64), approvalInstanceId: randomUUID(), formalCode: "他人原合同编号",
            responseSnapshot: { status: "in_approval" } } });
        });
        expect({ status: foreign.status, body: await foreign.json() }).toMatchObject({ status: 409, body: { message: "本次提交标识已用于其他内容，请刷新后重新提交" } });
        expect(await (await fetch(`${draft.base}/submission-requests/${foreignKey}`, { headers: draft.headers })).json()).toEqual({ status: "unknown" });

        const unknown = await submitAfterCollision(randomUUID(), ["idempotencyKey"]);
        expect({ status: unknown.status, body: await unknown.json() }).toMatchObject({ status: 503, body: { message: expect.stringContaining("保留本次标识") } });
        expect((await submitAfterCollision(randomUUID(), ["approvalInstanceId"])).status).toBe(500);
        expect(await store.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(0);
        expect(await store.auditLog.count()).toBe(auditCount);
        expect(await store.contractVersion.findUnique({ where: { id: draft.version.id } })).toMatchObject({ status: "draft" });

        let winningResult: unknown;
        response = await submitAfterCollision(input.idempotencyKey, ["idempotencyKey"], async data => {
          const round = await store.approvalInstance.findUniqueOrThrow({ where: { id: data.approvalInstanceId } });
          const committedVersion = await store.contractVersion.findUniqueOrThrow({ where: { id: draft.version.id } });
          winningResult = data.responseSnapshot;
          return async () => {
            await store.approvalInstance.create({ data: round });
            await store.contractVersion.update({ where: { id: draft.version.id }, data: committedVersion });
            await store.contract.update({ where: { id: draft.contract.id }, data: { code: data.formalCode } });
            await receipts.create({ data });
          };
        });
        expect(await response.clone().json()).toEqual(winningResult);
        expect(await store.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(1);
        expect(await store.auditLog.count()).toBe(auditCount);
      } else {
        response = await submit();
      }
      const result = await response.json();
      expect({ status: response.status, result }).toMatchObject({ status: 201, result: { contractVersionId: draft.version.id, status: "in_approval" } });
      const queuedNotices = verifyDutyNotices ? await approvalNoticeIntents(server, result.approvalInstanceId) : [];
      if (verifyDutyNotices) {
        expect(await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))
          .toMatchObject({ signingSubjectType: "our_company" });
        expect(queuedNotices).toHaveLength(1);
        expect(queuedNotices).toContainEqual(expect.objectContaining({ metadata: expect.objectContaining({
          stage: "approval", nodeIndex: 0, recipientId: duties[0].actor,
          contractVersionId: draft.version.id, businessCode: result.formalCode
        }) }));
      }
      const submissionReceipt = await fetch(`${draft.base}/submission-requests/${input.idempotencyKey}`, { headers: draft.headers });
      expect({ status: submissionReceipt.status, body: await submissionReceipt.json() }).toMatchObject({ status: 200, body: { status: "submitted", result, requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/u), intent: { expectedRevision: input.expectedRevision, submissionProtocolVersion: 2, documentContentRevision: input.documentContentRevision, documentContentFingerprint: input.documentContentFingerprint, generatedDocumentId: input.generatedDocumentId, sourceSha256: input.sourceSha256, blanksReviewed: true } } });
      const getReceipt = (key = input.idempotencyKey, headers = draft.headers) => fetch(`${draft.base}/submission-requests/${key}`, { headers });
      const auditBeforeReceiptChecks = await server.store.prisma.auditLog.count();
      expect(await (await getReceipt(randomUUID())).json()).toEqual({ status: "unknown" });
      expect((await getReceipt(input.idempotencyKey, { ...draft.headers, authorization: `Bearer ${director}` })).status).toBe(403);
      const originalReceipt = await server.store.prisma.contractDraftSubmissionRequest.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      await server.store.prisma.contractDraftSubmissionRequest.update({ where: { idempotencyKey: input.idempotencyKey }, data: { requestSha256: "f".repeat(64) } });
      expect(await (await getReceipt()).json()).toEqual({ status: "unknown" });
      await server.store.prisma.contractDraftSubmissionRequest.update({ where: { idempotencyKey: input.idempotencyKey }, data: { requestSha256: originalReceipt!.requestSha256 } });
      // An old writer or import can attach non-public facts to the stored JSON.
      const contaminatedResult = { ...result, partyEntrySnapshots: [{ projectId: randomUUID(), privateNote: "合成异项目内部资料" }] };
      await server.store.prisma.contractDraftSubmissionRequest.update({
        where: { idempotencyKey: input.idempotencyKey },
        data: { responseSnapshot: contaminatedResult }
      });
      const [projectedRead, projectedReplay] = await Promise.all([getReceipt(), submit()]);
      expect({
        readStatus: projectedRead.status,
        readResult: (await projectedRead.json()).result,
        replayStatus: projectedReplay.status,
        replayResult: await projectedReplay.json()
      }).toEqual({ readStatus: 200, readResult: result, replayStatus: 201, replayResult: result });
      if (verifyDutyNotices) expect(await approvalNoticeIntents(server, result.approvalInstanceId)).toEqual(queuedNotices);
      expect(await server.store.prisma.contractDraftSubmissionRequest.findUnique({ where: { idempotencyKey: input.idempotencyKey } }))
        .toMatchObject({ responseSnapshot: contaminatedResult });
      for (const badResult of [{ ...result, formalCode: "另一正式编号" }, { contractVersionId: result.contractVersionId, approvalInstanceId: result.approvalInstanceId, status: result.status }]) {
        await server.store.prisma.contractDraftSubmissionRequest.update({ where: { idempotencyKey: input.idempotencyKey }, data: { responseSnapshot: badResult } });
        expect(await (await getReceipt()).json()).toEqual({ status: "unknown" });
        expect((await submit()).status).toBe(503);
      }
      await server.store.prisma.contractDraftSubmissionRequest.update({ where: { idempotencyKey: input.idempotencyKey }, data: { responseSnapshot: originalReceipt!.responseSnapshot } });
      expect(await server.store.prisma.auditLog.count()).toBe(auditBeforeReceiptChecks);
      const rounds = await server.store.prisma.approvalInstance.findMany({ where: { businessId: draft.version.id } });
      expect(rounds).toHaveLength(1);
      expect((await server.store.prisma.contract.findUnique({ where: { id: draft.contract.id } }))!.contractTypeKey).toBe(contractType);
      expect(rounds[0].frozenNodes).toEqual([
        expect.objectContaining({ protocolVersion: 1, executionMode: "serial", roleKeys: ["project_manager"] }),
        expect.objectContaining({ protocolVersion: 1, executionMode: "serial", roleKeys: [firstDutyRole] }),
        expect.objectContaining({ protocolVersion: 1, executionMode: "serial", roleKeys: ["contract_director"] }),
        expect.objectContaining({ protocolVersion: 1, executionMode: "serial", roleKeys: ["finance_director"] }),
        expect.objectContaining({ protocolVersion: 1, executionMode: "serial", roleKeys: ["deputy_general_manager"] }),
        expect.objectContaining({ protocolVersion: 1, executionMode: "serial", roleKeys: ["chairman", "general_manager"] })
      ]);
      expect((rounds[0].frozenNodes as unknown[])).toHaveLength(6);
      const frozen = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      expect(frozen!.readinessSnapshot).toMatchObject({ submissionProtocolVersion: 2, documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, amountYuan: sourceAmount, paymentTerms: { originalText: "", stages: [] } });
      expect(await (await submit()).json()).toEqual(result);
      expect((await rawSubmit({ ...input, sourceSha256: "e".repeat(64) })).status).toBe(409);
      expect((await rawSubmit(input, { ...draft.headers, authorization: `Bearer ${director}` })).status).toBe(409);
      expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(1);
      if (parallelRace) {
        const tokens = await Promise.all(duties.map(duty => loginTemplateActor(server, duty.actor)));
        const base = await server.app.getUrl();
        const readReviewDetail = async (token: string) => {
          const response = await fetch(`${base}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, {
            headers: { ...draft.headers, authorization: `Bearer ${token}` }
          });
          return { status: response.status, detail: await response.json() };
        };
        const getReviewContext = async (index: number, expectedNodeIndex = duties[index].index) => {
          const { status, detail } = await readReviewDetail(tokens[index]);
          expect({ status, context: detail.reviewApprovalContext }).toMatchObject({
            status: 200, context: { expectedApprovalInstanceId: rounds[0].id,
              expectedNodeIndex, expectedParallelApprovalEpoch: expect.stringMatching(/^[a-f0-9]{64}$/u) }
          });
          return detail.reviewApprovalContext;
        };
        const firstContext = await getReviewContext(0, 0);
        const postReview = (index: number, coordinates: object, decision = "approve") =>
          fetch(`${base}/contracts/${draft.version.id}/approval`, {
            method: "POST", headers: { ...draft.headers, authorization: `Bearer ${tokens[index]}` },
            body: JSON.stringify({ decision, ...coordinates,
              ...(decision === "reject" ? { comment: "退回核对纸面正文" } : {}),
              ...(duties[index].actor === "staff" ? { selfReviewReason: "核对当前全部正文", confirmationPassword: server.password } : {}) })
          });
        const approveDuty = async (index: number) => {
          const ctx = await getReviewContext(index, index);
          expect((await postReview(index, ctx)).status).toBe(201);
        };
        expect((await postReview(0, { ...firstContext, expectedParallelApprovalEpoch: "f".repeat(64) })).status).toBe(409);
        expect((await postReview(0, { ...firstContext, expectedParallelApprovalEpoch: undefined,
          expectedApprovalUpdatedAt: "2000-01-01T00:00:00.000Z" })).status).toBe(409);
        expect(await server.store.prisma.approvalActionLog.count({ where: { approvalInstanceId: rounds[0].id } })).toBe(0);
        const readActions = () => server.store.prisma.approvalActionLog.findMany({ where: { approvalInstanceId: rounds[0].id } });
        const readVersion = () => server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
        const readRound = () => server.store.prisma.approvalInstance.findUnique({ where: { id: rounds[0].id } });
        const countSealTasks = () => server.store.prisma.contractSealTask.count({ where: { approvalInstanceId: rounds[0].id } });
        if (scenario === "rotatedDuty") {
          await approveDuty(0);
          const ctx1 = await getReviewContext(1, 1);
          await server.store.prisma.userPosition.deleteMany({ where: { userId: "employee", positionId: "material_director", projectId: null } });
          await server.store.prisma.userPosition.create({ data: { userId: "finance", positionId: "material_director", projectId: null } });
          expect((await postReview(1, ctx1)).status).toBe(403);
          const replacement = await getReviewContext(3, 1);
          expect(replacement.expectedParallelApprovalEpoch).toBe(ctx1.expectedParallelApprovalEpoch);
          expect((await postReview(3, replacement)).status).toBe(201);
          expect(await readActions()).toEqual(expect.arrayContaining([expect.objectContaining({
            actorUserId: "finance", representedUserId: "finance", approvedRoleKey: "material_director"
          })]));
          expect(await countSealTasks()).toBe(0);
        } else if (scenario === "scopedDuty") {
          await approveDuty(0);
          await approveDuty(1);
          const ctx2 = await getReviewContext(2, 2);
          await server.store.prisma.userPosition.deleteMany({ where: { userId: "employee", positionId: "material_director", projectId: null } });
          await server.store.prisma.projectMember.create({ data: { projectId: draft.projectId, userId: "employee", positionKey: "contract_staff" } });
          const mandate = await server.store.prisma.approvalDelegation.create({ data: {
            fromUserId: "director", toUserId: "employee", actionKey: "contract.approve", resourceType: "contract_approval_duty",
            resourceId: `${rounds[0].id}:3`, enabled: true, startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 600_000)
          } });
          expect((await readReviewDetail(tokens[1])).detail.reviewApprovalContext).toBeNull();
          expect((await postReview(1, ctx2)).status).toBe(403);
          await server.store.prisma.approvalDelegation.update({ where: { id: mandate.id }, data: { resourceId: `${rounds[0].id}:2` } });
          const delegated = await getReviewContext(1, 2);
          expect(delegated.expectedParallelApprovalEpoch).toBe(ctx2.expectedParallelApprovalEpoch);
          expect((await postReview(1, delegated)).status).toBe(201);
          expect(await readActions()).toEqual(expect.arrayContaining([expect.objectContaining({
            actorUserId: "employee", representedUserId: "director", approvedRoleKey: "contract_director",
            metadata: expect.objectContaining({ delegationId: mandate.id })
          })]));
          expect(await countSealTasks()).toBe(0);
        } else if (scenario === "sameDuty") {
          await approveDuty(0);
          await approveDuty(1);
          const [ctxDirector, ctxFinance] = await Promise.all([getReviewContext(2, 2), getReviewContext(3, 2)]);
          const outcomes = await Promise.all([postReview(2, ctxDirector), postReview(3, ctxFinance)]);
          expect(outcomes.map(response => response.status).sort()).toEqual([201, 403]);
          expect((await readActions()).filter(a => a.approvedRoleKey === "contract_director")).toEqual([expect.objectContaining({
            approvedRoleKey: "contract_director", action: "approve", signatureFileIdSnapshot: expect.any(String)
          })]);
          expect(await readRound()).toMatchObject({ status: "in_progress" });
          expect(await readVersion()).toMatchObject({ status: "in_approval" });
          expect(await countSealTasks()).toBe(0);
        } else if (scenario === "terminalRace" || scenario === "rejectedThenLate") {
          for (let i = 0; i < 5; i++) await approveDuty(i);
          const ctx5 = await getReviewContext(5, 5);
          const rejectionContext = await getReviewContext(1, 5);
          expect(rejectionContext.expectedParallelApprovalEpoch).toBe(ctx5.expectedParallelApprovalEpoch);
          const reject = () => postReview(1, rejectionContext, "reject");
          const approve = () => postReview(5, ctx5);
          const [rejection, approval] = scenario === "terminalRace"
            ? await Promise.all([reject(), approve()])
            : [await reject(), await approve()];
          expect([rejection.status, approval.status].sort()).toEqual([201, 409]);
          if (scenario === "rejectedThenLate") expect(rejection.status).toBe(201);
          const rejected = rejection.status === 201;
          const actions = await readActions();
          expect(actions).toHaveLength(6);
          expect(await readRound()).toMatchObject({ status: rejected ? "rejected" : "approved" });
          expect(await readVersion()).toMatchObject({ status: rejected ? "draft" : "approved_pending_seal" });
          expect(await countSealTasks()).toBe(rejected ? 0 : 1);
          expect(actions.filter(action => action.action === "reject")).toHaveLength(rejected ? 1 : 0);
          expect(actions.filter(action => action.signatureFileIdSnapshot)).toHaveLength(rejected ? 0 : 6);
          expect((await postReview(5, ctx5)).status).toBe(409);
          expect(await readActions()).toEqual(actions);
        } else {
          for (let i = 0; i < duties.length; i++) await approveDuty(i);
          const actions = await readActions();
          expect(actions.map(action => action.approvedRoleKey).sort()).toEqual(duties.map(duty => duty.role).sort());
          expect(actions.every(action => action.action === "approve" && action.signatureFileIdSnapshot)).toBe(true);
          expect(await readVersion()).toMatchObject({ status: "approved_pending_seal" });
          expect(await countSealTasks()).toBe(1);
          expect(await server.store.prisma.contractSealTask.findMany({ where: { contractVersionId: draft.version.id } })).toEqual([
            expect.objectContaining({ approvalInstanceId: rounds[0].id, handlerUserId: "staff", status: "in_seal" })
          ]);
        }
        expect(await server.store.prisma.operatingImpactEntry.count()).toBe(0);
        return;
      }
      await server.store.prisma.position.upsert({ where: { id: "project_manager" }, create: { id: "project_manager", key: "project_manager" }, update: {} });
      await server.store.prisma.userPosition.create({ data: { userId: "manager", positionId: "project_manager", projectId: draft.projectId } });
      const manager = await loginTemplateActor(server, "manager");
      const signature = await server.files.uploadPrivateFile({ originalName: "合成签字.png", mimeType: "image/png", sizeBytes: signatureBytes.length, buffer: signatureBytes, uploadedByUserId: "manager" });
      await server.store.prisma.handwrittenSignatureVersion.create({ data: { userId: "manager", source: "canvas", fileId: signature.id, contentSha256: createHash("sha256").update(signatureBytes).digest("hex") } });
      const directorSignature = await server.files.uploadPrivateFile({ originalName: "合成主管签字.png", mimeType: "image/png", sizeBytes: signatureBytes.length, buffer: signatureBytes, uploadedByUserId: "director" });
      await server.store.prisma.handwrittenSignatureVersion.create({ data: { userId: "director", source: "canvas", fileId: directorSignature.id, contentSha256: createHash("sha256").update(signatureBytes).digest("hex") } });
      const coordinates = { decision: "approve", expectedContractUpdatedAt: frozen!.updatedAt, expectedApprovalInstanceId: rounds[0].id, expectedNodeIndex: 0, expectedApprovalUpdatedAt: rounds[0].updatedAt };
      const reviewRequest = async (patch: object = {}, token = manager) => fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${token}` }, body: JSON.stringify({ ...coordinates, ...patch }) });
      const currentReviewCoordinates = async () => {
        const response = await fetch(`${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, {
          headers: { ...draft.headers, authorization: `Bearer ${manager}` }
        });
        expect(response.status).toBe(200);
        const { reviewApprovalContext } = await response.json();
        expect(reviewApprovalContext).toMatchObject({ expectedNodeIndex: 0,
          expectedParallelApprovalEpoch: expect.stringMatching(/^[a-f0-9]{64}$/u) });
        return reviewApprovalContext;
      };
      const oldApprovalCoordinates = verifyGeneratedApprovalPdf ? await currentReviewCoordinates() : null;
      for (const patch of [{ expectedNodeIndex: "0" }, { expectedNodeIndex: -1 }, { expectedNodeIndex: 99 }, { expectedNodeIndex: 1 }, { expectedApprovalInstanceId: randomUUID() }]) expect((await reviewRequest(patch)).status).toBe(403);
      expect((await reviewRequest({ expectedApprovalUpdatedAt: "2000-01-01T00:00:00.000Z" })).status).toBe(409);
      const technical = await loginTemplateActor(server, "technical");
      expect((await reviewRequest({}, technical)).status).toBe(403);
      expect(await server.store.prisma.approvalActionLog.count({ where: { approvalInstanceId: rounds[0].id } })).toBe(0);
      const reject = contractType === "other" || scenario === "rejectLifecycle";
      if (reject) {
        const review = await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${manager}` }, body: JSON.stringify({ decision: "approve", expectedContractUpdatedAt: frozen!.updatedAt, expectedApprovalInstanceId: rounds[0].id, expectedNodeIndex: 0, expectedApprovalUpdatedAt: rounds[0].updatedAt }) });
        expect({ status: review.status, body: await review.json() }).toMatchObject({ status: 201, body: { status: "in_approval" } });
        const afterReview = await server.store.prisma.approvalInstance.findUnique({ where: { id: rounds[0].id } });
        expect((afterReview!.frozenNodes as Array<Record<string, unknown>>)[0]).toMatchObject({ approvedRoleKeys: ["project_manager"] });
        expect((afterReview!.frozenNodes as Array<Record<string, unknown>>)[1]).toMatchObject({ approvedRoleKeys: [] });
        expect(await server.store.prisma.approvalActionLog.findMany({ where: { approvalInstanceId: rounds[0].id } })).toEqual([expect.objectContaining({ actorUserId: "manager", approvedRoleKey: "project_manager", signatureFileIdSnapshot: signature.id, signatureSha256Snapshot: createHash("sha256").update(signatureBytes).digest("hex") })]);
        expect((await reviewRequest()).status).toBe(403);
      }
      const approvalFormUrl = `${await server.app.getUrl()}/approval-forms/contract_version/${draft.version.id}`;
      const getApprovalCapability = () => fetch(approvalFormUrl + "/capability", { headers: draft.headers });
      const downloadApprovalPdf = (oldEtag?: string) => fetch(approvalFormUrl + "/download", {
        method: "POST", headers: { ...draft.headers, ...(oldEtag ? { "if-none-match": oldEtag } : {}) },
        body: JSON.stringify({ confirmationPassword: server.password, downloadReason: "核对本轮合同审批单" })
      });
      let oldPdfSha: string | undefined, oldPdfEtag: string | undefined;
      if (verifyGeneratedApprovalPdf) {
        const capability = await getApprovalCapability();
        expect(capability.status).toBe(200);
        expect(capability.headers.get("cache-control")).toBe("no-store");
        expect(await capability.json()).toEqual({ available: true, incomplete: true });
        const pdfResponse = await downloadApprovalPdf();
        expect(pdfResponse.status).toBe(201);
        expect(pdfResponse.headers.get("cache-control")).toBe("no-store");
        const bytes = Buffer.from(await pdfResponse.arrayBuffer());
        expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
        oldPdfSha = createHash("sha256").update(bytes).digest("hex");
        oldPdfEtag = pdfResponse.headers.get("etag") ?? '"' + oldPdfSha + '"';
      }
      const currentVersion = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      const currentRound = await server.store.prisma.approvalInstance.findUnique({ where: { id: rounds[0].id } });
      const endCoordinates = {
        expectedContractUpdatedAt: currentVersion!.updatedAt, expectedApprovalInstanceId: rounds[0].id,
        expectedApprovalUpdatedAt: currentRound!.updatedAt
      };
      if (reject) {
        const blockedWithdraw = await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval-withdrawal`, {
          method: "POST", headers: draft.headers, body: JSON.stringify({ ...endCoordinates, expectedNodeIndex: 1 })
        });
        expect({ status: blockedWithdraw.status, body: await blockedWithdraw.json() }).toMatchObject({
          status: 409,
          body: { message: "已有审批人同意，当前不可自行撤回，请联系后续审批人退回" }
        });
        await server.store.prisma.position.upsert({
          where: { id: firstDutyRole }, create: { id: firstDutyRole, key: firstDutyRole }, update: {}
        });
        const rejectionDuty = await server.store.prisma.userPosition.create({
          data: { userId: "finance", positionId: firstDutyRole, projectId: null }
        });
        const reason = "请复核当前合同内容";
        const response = await reviewRequest({
          ...endCoordinates, decision: "reject", expectedNodeIndex: 1, comment: reason
        }, await loginTemplateActor(server, "finance"));
        expect({ status: response.status, body: await response.json() }).toMatchObject({ status: 201, body: { status: "draft" } });
        const rejection = await server.store.prisma.approvalActionLog.findFirst({ where: { approvalInstanceId: rounds[0].id, action: "reject" } });
        expect(rejection).toMatchObject({ actorUserId: "finance", comment: reason });
        expect(rejection?.signatureFileIdSnapshot).toBeFalsy();
        expect(rejection?.signatureSha256Snapshot).toBeFalsy();
        expect(rejection?.signatureVersionIdSnapshot).toBeFalsy();
        await server.store.prisma.userPosition.deleteMany({ where: { id: rejectionDuty.id } });
      } else {
        const response = await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval-withdrawal`, {
          method: "POST", headers: draft.headers, body: JSON.stringify({ ...endCoordinates, expectedNodeIndex: 0 })
        });
        expect({ status: response.status, body: await response.json() }).toMatchObject({ status: 201, body: { status: "draft" } });
      }
      expect((await server.store.prisma.approvalInstance.findUnique({ where: { id: rounds[0].id } }))!.status)
        .toBe(reject ? "rejected" : "withdrawn");
      expect(await (await getReceipt()).json()).toMatchObject({ status: "submitted", result, intent: { documentContentRevision: input.documentContentRevision, documentContentFingerprint: input.documentContentFingerprint } });
      expect(await (await submit()).json()).toEqual(result);
      expect(await server.store.prisma.approvalActionLog.findMany({ where: { approvalInstanceId: rounds[0].id, action: "approve" } })).toEqual(
        reject
          ? [
              expect.objectContaining({ actorUserId: "manager", approvedRoleKey: "project_manager",
                signatureFileIdSnapshot: null, signatureSha256Snapshot: null, signatureVersionIdSnapshot: null })
            ]
          : []
      );
      expect(await server.store.prisma.handwrittenSignatureVersion.findFirst({ where: { userId: "manager", fileId: signature.id } })).not.toBeNull();
      const endedActions = await server.store.prisma.approvalActionLog.findMany({ where: { approvalInstanceId: rounds[0].id } });
      expect((await reviewRequest()).status).toBe(409);
      if (oldApprovalCoordinates) {
        expect((await reviewRequest(oldApprovalCoordinates)).status).toBe(409);
        expect(await server.store.prisma.approvalActionLog.findMany({ where: { approvalInstanceId: rounds[0].id } })).toEqual(endedActions);
        expect(await server.store.prisma.operatingImpactEntry.count()).toBe(0);
      }
      if (verifyGeneratedApprovalPdf) {
        const capability = await getApprovalCapability();
        expect(capability.headers.get("cache-control")).toBe("no-store");
        expect(await capability.json()).toEqual({ available: false });
        expect([400, 403, 409]).toContain((await downloadApprovalPdf(oldPdfEtag)).status);
        expect(await server.store.prisma.auditLog.count({
          where: { businessId: draft.version.id, action: "approval.form.download" }
        })).toBe(1);
      }
      const editable = await fetch(`${draft.base}/document-body`, { headers: draft.headers }).then(r => r.json()) as Body;
      const ordinary = editable.blocks.find(block => block.text.startsWith("手工条款："))!;
      const changed = await saveTask12Body( { protocolVersion: 1, layoutTemplateVersionId: layout.id, sourceSha256: layout.sha256, edits: [{ positionId: ordinary.id, text: reject ? "手工条款：驳回后修改，所有职责须重新签字。" : "手工条款：撤回后修改，所有职责须重新签字。" }], additions: [] });
      expect(changed.status === 200 ? "OK" : await changed.text()).toBe("OK");
      expect((await rawSubmit({ ...input, idempotencyKey: randomUUID() })).status).toBe(409);
      const revised = await fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(r => r.json());
      expect(revised.version.documentContentFingerprint).not.toBe(input.documentContentFingerprint);
      expect(await (await getReceipt()).json()).toMatchObject({ status: "submitted", result, intent: { expectedRevision: input.expectedRevision, documentContentFingerprint: input.documentContentFingerprint } });
      const revisedWordBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`合成修订Word事实:${revised.version.documentContentFingerprint}`)]);
      const revisedPdfBytes = buildSyntheticPdf(`合成修订PDF事实:${revised.version.documentContentFingerprint}`);
      const revisedWord = await server.files.uploadPrivateFile({ originalName: "修订合成.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: revisedWordBytes, sizeBytes: revisedWordBytes.length, uploadedByUserId: "staff" });
      const revisedPdf = await server.files.uploadPrivateFile({ originalName: "修订合成.pdf", mimeType: "application/pdf", buffer: revisedPdfBytes, sizeBytes: revisedPdfBytes.length, uploadedByUserId: "staff" });
      const secondDocument = await server.store.prisma.contractGeneratedDocument.create({ data: { ...document, id: randomUUID(), docxFileId: revisedWord.id, pdfFileId: revisedPdf.id, sourceRevision: revised.version.draftRevision, idempotencyKey: randomUUID(), inputSnapshot: { ...((document as unknown as Record<string, unknown>).inputSnapshot as object), documentContentRevision: revised.version.documentContentRevision, documentContentFingerprint: revised.version.documentContentFingerprint } } });
      const second = await rawSubmit({ ...input, idempotencyKey: randomUUID(), expectedRevision: revised.version.draftRevision, documentContentRevision: revised.version.documentContentRevision, documentContentFingerprint: revised.version.documentContentFingerprint, generatedDocumentId: secondDocument.id });
      const secondResult = await second.json();
      expect({ status: second.status, body: secondResult }).toMatchObject({ status: 201, body: { status: "in_approval" } });
      expect(secondResult.approvalInstanceId).not.toBe(rounds[0].id);
      expect(await (await submit()).json()).toEqual(result);
      expect(await server.store.prisma.approvalInstance.count({ where: { businessId: draft.version.id } })).toBe(2);
      const originalRound = await server.store.prisma.approvalInstance.findUnique({ where: { id: rounds[0].id } });
      expect((originalRound!.frozenNodes as Array<Record<string, unknown>>)[0].submissionSnapshot).toMatchObject({ documentContentFingerprint: input.documentContentFingerprint, generatedDocumentId: document.id });
      const secondRound = await server.store.prisma.approvalInstance.findUnique({ where: { id: secondResult.approvalInstanceId } });
      expect((secondRound!.frozenNodes as Array<Record<string, unknown>>).every(node => Array.isArray(node.approvedRoleKeys) && node.approvedRoleKeys.length === 0)).toBe(true);
      expect(await server.store.prisma.approvalActionLog.count({ where: { approvalInstanceId: rounds[0].id, action: "approve" } })).toBe(reject ? 1 : 0);
      expect(await server.store.prisma.approvalActionLog.count({ where: { approvalInstanceId: secondRound!.id } })).toBe(0);
      if (oldApprovalCoordinates) {
        const newCoordinates = await currentReviewCoordinates();
        expect(newCoordinates.expectedApprovalInstanceId).toBe(secondRound!.id);
        expect(newCoordinates.expectedParallelApprovalEpoch).not.toBe(oldApprovalCoordinates.expectedParallelApprovalEpoch);
        expect((await reviewRequest(oldApprovalCoordinates)).status).toBe(403);
        expect((await reviewRequest({ ...newCoordinates,
          expectedParallelApprovalEpoch: oldApprovalCoordinates.expectedParallelApprovalEpoch })).status).toBe(409);
        expect(await server.store.prisma.approvalActionLog.count({ where: { approvalInstanceId: secondRound!.id } })).toBe(0);
        const pdfResponse = await downloadApprovalPdf(oldPdfEtag);
        expect({ status: pdfResponse.status, reason: pdfResponse.ok ? null : await pdfResponse.clone().json() }).toEqual({ status: 201, reason: null });
        expect(pdfResponse.headers.get("cache-control")).toBe("no-store");
        const bytes = Buffer.from(await pdfResponse.arrayBuffer());
        expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
        expect(createHash("sha256").update(bytes).digest("hex")).not.toBe(oldPdfSha);
        const downloads = await server.store.prisma.auditLog.findMany({
          where: { businessId: draft.version.id, action: "approval.form.download" }, orderBy: { createdAt: "asc" }
        });
        expect(downloads.map(log => (log.metadata as Prisma.JsonObject).approvalInstanceId))
          .toEqual([rounds[0].id, secondRound!.id]);
      }
      // Advance Round 2 through node 0 (project_manager) and node 1 (firstDutyRole) before testing node 2 (contract_director) delegation.
      const r2Node0Version = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      expect((await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval`, {
        method: "POST", headers: { ...draft.headers, authorization: `Bearer ${manager}` },
        body: JSON.stringify({ decision: "approve", expectedContractUpdatedAt: r2Node0Version!.updatedAt, expectedApprovalInstanceId: secondRound!.id, expectedNodeIndex: 0, expectedApprovalUpdatedAt: secondRound!.updatedAt })
      })).status).toBe(201);
      await server.store.prisma.position.upsert({ where: { id: firstDutyRole }, create: { id: firstDutyRole, key: firstDutyRole }, update: {} });
      const deputyFirstDuty = await server.store.prisma.userPosition.create({ data: { userId: "deputy", positionId: firstDutyRole, projectId: null } });
      const deputySignature = await server.files.uploadPrivateFile({ originalName: "合成副总前置签字.png", mimeType: "image/png", buffer: signatureBytes, sizeBytes: signatureBytes.length, uploadedByUserId: "deputy" });
      await server.store.prisma.handwrittenSignatureVersion.create({ data: { userId: "deputy", source: "canvas", fileId: deputySignature.id, contentSha256: createHash("sha256").update(signatureBytes).digest("hex") } });
      const deputyToken = await loginTemplateActor(server, "deputy");
      const r2Node1Version = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      const r2Node1Round = await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRound!.id } });
      expect((await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval`, {
        method: "POST", headers: { ...draft.headers, authorization: `Bearer ${deputyToken}` },
        body: JSON.stringify({ decision: "approve", expectedContractUpdatedAt: r2Node1Version!.updatedAt, expectedApprovalInstanceId: secondRound!.id, expectedNodeIndex: 1, expectedApprovalUpdatedAt: r2Node1Round!.updatedAt })
      })).status).toBe(201);
      await server.store.prisma.userPosition.deleteMany({ where: { id: deputyFirstDuty.id } });

      const employee = await loginTemplateActor(server, "employee");
      const secondVersion = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      const r2Node2Round = await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRound!.id } });
      const delegatedReview = async (token = employee) => fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${token}` }, body: JSON.stringify({ decision: "approve", expectedContractUpdatedAt: secondVersion!.updatedAt, expectedApprovalInstanceId: secondRound!.id, expectedNodeIndex: 2, expectedApprovalUpdatedAt: r2Node2Round!.updatedAt }) });
      const mandate = await server.store.prisma.approvalDelegation.create({ data: { fromUserId: "director", toUserId: "employee", actionKey: "contract.approve", resourceType: "contract_approval_duty", resourceId: `${secondRound!.id}:2`, enabled: true, startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 600_000) } });
      for (const patch of [{ actionKey: "settlement.approve" }, { resourceType: "spot_procurement_approval_duty" }, { resourceId: `${rounds[0].id}:2` }, { enabled: false }, { endsAt: new Date(Date.now() - 1) }]) {
        await server.store.prisma.approvalDelegation.update({ where: { id: mandate.id }, data: patch });
        expect((await delegatedReview()).status).toBe(403);
        await server.store.prisma.approvalDelegation.update({ where: { id: mandate.id }, data: { actionKey: "contract.approve", resourceType: "contract_approval_duty", resourceId: `${secondRound!.id}:2`, enabled: true, endsAt: new Date(Date.now() + 600_000) } });
      }
      await server.store.prisma.approvalDelegation.create({ data: { ...mandate, id: randomUUID(), toUserId: "technical" } });
      expect((await delegatedReview(technical)).status).toBe(403);
      const currentDirectorPosition = await server.store.prisma.userPosition.findFirst({ where: { userId: "director", positionId: "contract_director", projectId: null } });
      await server.store.prisma.userPosition.deleteMany({ where: { id: currentDirectorPosition!.id } });
      expect((await delegatedReview()).status).toBe(403);
      await server.store.prisma.userPosition.create({ data: currentDirectorPosition! });
      expect((await delegatedReview()).status).toBe(400); // Own actual signature is required.
      const employeeSignature = await server.files.uploadPrivateFile({ originalName: "合成受托人签字.png", mimeType: "image/png", buffer: signatureBytes, sizeBytes: signatureBytes.length, uploadedByUserId: "employee" });
      await server.store.prisma.handwrittenSignatureVersion.create({ data: { userId: "employee", source: "canvas", fileId: employeeSignature.id, contentSha256: createHash("sha256").update(signatureBytes).digest("hex") } });
      const delegated = await delegatedReview();
      expect({ status: delegated.status, body: await delegated.json() }).toMatchObject({ status: 201, body: { status: "in_approval" } });
      expect(await server.store.prisma.approvalActionLog.findMany({ where: { approvalInstanceId: secondRound!.id } })).toEqual(expect.arrayContaining([expect.objectContaining({ actorUserId: "employee", representedUserId: "director", approvedRoleKey: "contract_director", signatureFileIdSnapshot: employeeSignature.id, metadata: expect.objectContaining({ delegationId: mandate.id }) })]));
      const remainingDuties = [
        { index: 3, actor: "finance", role: "finance_director", projectId: null },
        { index: 4, actor: "employee", role: "deputy_general_manager", projectId: null },
        { index: 5, actor: "staff", role: "general_manager", projectId: null }
      ];
      for (const duty of remainingDuties) {
        await server.store.prisma.position.upsert({ where: { id: duty.role }, create: { id: duty.role, key: duty.role }, update: {} });
        await server.store.prisma.userPosition.create({ data: { userId: duty.actor, positionId: duty.role, projectId: duty.projectId } });
        const signingFile = await server.files.uploadPrivateFile({ originalName: "合成审批签字.png", mimeType: "image/png", buffer: signatureBytes, sizeBytes: signatureBytes.length, uploadedByUserId: duty.actor });
        await server.store.prisma.handwrittenSignatureVersion.create({ data: { userId: duty.actor, source: "canvas", fileId: signingFile.id, contentSha256: createHash("sha256").update(signatureBytes).digest("hex") } });
        const actorToken = await loginTemplateActor(server, duty.actor);
        const current = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
        const round = await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRound!.id } });
        if (duty.actor === "staff") {
          const selfReviewBase = { decision: "approve", expectedContractUpdatedAt: current!.updatedAt, expectedApprovalInstanceId: round!.id, expectedNodeIndex: duty.index, expectedApprovalUpdatedAt: round!.updatedAt };
          for (const confirmation of [{}, { selfReviewReason: "本人自审" }, { selfReviewReason: "本人自审", confirmationPassword: "wrong-synthetic-password" }]) {
            const denied = await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${actorToken}` }, body: JSON.stringify({ ...selfReviewBase, ...confirmation }) });
            expect(denied.status).toBe(400);
            expect(await server.store.prisma.contractSealTask.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
          }
        }
        const approval = await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${actorToken}` }, body: JSON.stringify({ decision: "approve", expectedContractUpdatedAt: current!.updatedAt, expectedApprovalInstanceId: round!.id, expectedNodeIndex: duty.index, expectedApprovalUpdatedAt: round!.updatedAt, ...(duty.actor === "staff" ? { selfReviewReason: "本人承担总经理职责并确认当前全部正文", confirmationPassword: server.password } : {}) }) });
        expect({ status: approval.status, body: await approval.json() }).toMatchObject({ status: 201, body: { status: duty.index === 5 ? "approved_pending_seal" : "in_approval" } });
        if (duty.index !== 5) expect(await server.store.prisma.contractSealTask.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
      }
      expect(await server.store.prisma.contractSealTask.findMany({ where: { contractVersionId: draft.version.id } })).toEqual([expect.objectContaining({ approvalInstanceId: secondRound!.id, handlerUserId: "staff", status: "in_seal", approvedByUserId: "staff", approvedAt: expect.any(Date) })]);
      expect(await server.store.prisma.auditLog.count({ where: { businessType: "contract_version", businessId: draft.version.id, action: "contract.seal_task.create" } })).toBe(1);
      const lastApproval = await server.store.prisma.approvalActionLog.findFirst({ where: { approvalInstanceId: secondRound!.id, approvedRoleKey: "general_manager", action: "approve" } });
      const handoffTask = await server.store.prisma.contractSealTask.findFirst({ where: { approvalInstanceId: secondRound!.id } });
      expect(handoffTask!.approvedAt).toEqual(lastApproval!.createdAt);
      expect((await server.store.prisma.auditLog.findFirst({ where: { businessId: draft.version.id, action: "contract.seal_task.create" } }))!.metadata).toMatchObject({ handoffKind: "parallel_approval_released_for_offline_seal", internalApprovalActionId: lastApproval!.id, internalApproverUserId: "staff" });
      const fullyApproved = await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRound!.id } });
      const fullyApprovedVersion = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
      const tooLateWithdrawal = await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/approval-withdrawal`, { method: "POST", headers: draft.headers, body: JSON.stringify({ expectedContractUpdatedAt: fullyApprovedVersion!.updatedAt, expectedApprovalInstanceId: fullyApproved!.id, expectedNodeIndex: 5, expectedApprovalUpdatedAt: fullyApproved!.updatedAt }) });
      expect(tooLateWithdrawal.status).toBe(409);
      expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal_task.create" } })).toBe(1);
      await server.store.prisma.position.upsert({ where: { id: "comprehensive_director" }, create: { id: "comprehensive_director", key: "comprehensive_director" }, update: {} });
      await server.store.prisma.userPosition.create({ data: { userId: "director", positionId: "comprehensive_director", projectId: null } });
      const sealTask = await server.store.prisma.contractSealTask.findFirst({ where: { contractVersionId: draft.version.id } });
      const sealConfirmation = { expectedApprovalInstanceId: secondRound!.id, expectedSealTaskId: sealTask!.id, documentContentRevision: revised.version.documentContentRevision, documentContentFingerprint: revised.version.documentContentFingerprint, confirmed: true };
      const confirmSeal = async (patch: object = {}, token = director) => fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/seal-confirmation`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${token}` }, body: JSON.stringify({ ...sealConfirmation, ...patch }) });
      for (const patch of [{ expectedApprovalInstanceId: rounds[0].id }, { expectedSealTaskId: randomUUID() }, { documentContentRevision: sealConfirmation.documentContentRevision + 1 }, { documentContentFingerprint: "f".repeat(64) }]) expect((await confirmSeal(patch)).status).toBe(409);
      expect((await confirmSeal({ confirmed: false })).status).toBe(400);
      const staff = await loginTemplateActor(server, "staff");
      expect((await confirmSeal({}, staff)).status).toBe(403);
      await server.store.prisma.userPosition.create({ data: { userId: "technical", positionId: "comprehensive_director", projectId: null } });
      expect((await confirmSeal({}, technical)).status).toBe(403);
      expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal.complete" } })).toBe(0);
      for (const [path, body] of [["seal-approval", {}], ["seal/approve", { confirmationPassword: server.password }], ["seal/complete", { firstPartySignedOrStamped: true, companySealCompleted: true, crossPageSealCompleted: true, signingDateCompleted: true }]] as const) {
        const legacy = await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/${path}`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${director}` }, body: JSON.stringify(body) });
        expect(legacy.status).toBe(404);
      }
      const lifecycleBeforeSealResponse = await fetch(`${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: { ...draft.headers, authorization: `Bearer ${director}` } });
      const lifecycleBeforeSeal = await lifecycleBeforeSealResponse.json();
      expect({ status: lifecycleBeforeSealResponse.status, context: lifecycleBeforeSeal.v2Lifecycle }).toMatchObject({ status: 200, context: {
        status: "ready", protocolVersion: 2, source: "generated_approval", scope: "inside_original", webWriteReleased: true,
        contractVersionId: draft.version.id, approvalInstanceId: secondRound!.id, sealTaskId: sealTask!.id,
        documentContentRevision: sealConfirmation.documentContentRevision, documentContentFingerprint: sealConfirmation.documentContentFingerprint,
        state: "pending_seal", sealAction: { eligible: true, enabled: true }, archiveAction: { eligible: false, enabled: false },
        sealOutcome: { status: "pending", completedAt: null, completedByUserId: null }, approvalSource: { status: "references_ready" }
      } });
      expect(lifecycleBeforeSeal.availableActions).toEqual(expect.arrayContaining([expect.objectContaining({ key: "confirm_seal_v2", enabled: true })]));
      expect(lifecycleBeforeSeal.availableActionKeys).not.toEqual(expect.arrayContaining(["approve_seal"]));
      if (!operatingEnabled && handlerRole === "project_staff") {
        const currentParty = await server.store.prisma.contractPartySnapshot.findUniqueOrThrow({ where: { id: selectedParty!.id } });
        if (contractType === "other") {
          expect(currentParty.businessPartyVersionId).toBeNull();
          expect(await server.store.prisma.businessParty.count({ where: { name: "当单相对方" } })).toBe(0);
        }
        await server.store.prisma.contractPartySnapshot.update({ where: { id: currentParty.id }, data: { snapshot: { name: "冻结后被替换的当单相对方" } } });
        const changedParty = await fetch(`${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: { ...draft.headers, authorization: `Bearer ${director}` } }).then(response => response.json());
        expect(changedParty.v2Lifecycle).toMatchObject({ status: "unavailable", webWriteReleased: false, sealAction: { enabled: false }, archiveAction: { enabled: false } });
        await server.store.prisma.contractPartySnapshot.update({ where: { id: currentParty.id }, data: { snapshot: currentParty.snapshot } });
      }

      if (contractType === "material_purchase" && !operatingEnabled && handlerRole === "project_staff") {
        const freshRound = await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRound!.id } });
        const originalNodes = freshRound!.frozenNodes as Prisma.JsonArray;
        const firstNode = originalNodes[0] as Prisma.JsonObject;
        const originalSnapshot = firstNode.submissionSnapshot as Prisma.JsonObject;
        const selectedDocument = await server.store.prisma.contractGeneratedDocument.findUnique({ where: { id: String(originalSnapshot.generatedDocumentId) } });
        const originalTrace = selectedDocument!.inputSnapshot as Prisma.JsonObject;
        const snapshotWithoutSHA = { ...originalSnapshot }; delete snapshotWithoutSHA.sourceSha256;
        const traceMappingWithoutSHA = { ...(originalTrace.layoutSourceMapping as Prisma.JsonObject) }; delete traceMappingWithoutSHA.sourceSha256;
        await server.store.prisma.approvalInstance.update({ where: { id: freshRound!.id }, data: { frozenNodes: originalNodes.map((node, index) => index === 0 ? { ...firstNode, submissionSnapshot: snapshotWithoutSHA } : node) } });
        await server.store.prisma.contractGeneratedDocument.update({ where: { id: selectedDocument!.id }, data: { inputSnapshot: { ...originalTrace, layoutSourceMapping: traceMappingWithoutSHA } } });
        const absentSource = await fetch(`${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: { ...draft.headers, authorization: `Bearer ${director}` } }).then(response => response.json());
        expect(absentSource.v2Lifecycle).toMatchObject({ status: "unavailable", sealAction: { eligible: false, enabled: false }, archiveAction: { eligible: false, enabled: false } });
        expect(absentSource.v2Lifecycle).not.toHaveProperty("approvalInstanceId");
        await server.store.prisma.approvalInstance.update({ where: { id: freshRound!.id }, data: { frozenNodes: originalNodes } });
        await server.store.prisma.contractGeneratedDocument.update({ where: { id: selectedDocument!.id }, data: { inputSnapshot: originalTrace } });
        const readContextDetail = (token = director) => fetch(`${awaitUrl}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: { ...draft.headers, authorization: `Bearer ${token}` } }).then(response => response.json());
        const awaitUrl = await server.app.getUrl();
        const originalFileRefs = originalSnapshot.files as Prisma.JsonArray;
        const wordFileRef = originalFileRefs.map(raw => raw as Prisma.JsonObject).find(ref => ref.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document")!;
        const missingHashRefs = originalFileRefs.map(raw => { const ref = raw as Prisma.JsonObject; return ref.fileId === wordFileRef.fileId ? { ...ref, contentSha256: null } : ref; });
        await server.store.prisma.approvalInstance.update({ where: { id: freshRound!.id }, data: { frozenNodes: originalNodes.map((node, index) => index === 0 ? { ...firstNode, submissionSnapshot: { ...originalSnapshot, files: missingHashRefs } } : node) } });
        await server.store.prisma.fileObject.update({ where: { id: String(wordFileRef.fileId) }, data: { contentSha256: null } });
        expect((await readContextDetail()).v2Lifecycle).toMatchObject({ status: "unavailable", sealAction: { eligible: false, enabled: false } });
        await server.store.prisma.approvalInstance.update({ where: { id: freshRound!.id }, data: { frozenNodes: originalNodes } });
        await server.store.prisma.fileObject.update({ where: { id: String(wordFileRef.fileId) }, data: { contentSha256: wordFileRef.contentSha256 } });
        const originalTask = await server.store.prisma.contractSealTask.findUnique({ where: { id: sealTask!.id } });
        await server.store.prisma.contractSealTask.update({ where: { id: sealTask!.id }, data: { approvalInstanceId: rounds[0].id } });
        const staleRoundContext = await readContextDetail();
        expect(staleRoundContext.v2Lifecycle).toMatchObject({ status: "unavailable", webWriteReleased: false });
        expect(staleRoundContext.availableActions.some((action: { key: string }) => ["approve_seal", "complete_seal", "upload_archive", "confirm_archive", "upload_final_contract", "confirm_final_contract"].includes(action.key))).toBe(false);
        await server.store.prisma.contractSealTask.update({ where: { id: sealTask!.id }, data: { approvalInstanceId: originalTask!.approvalInstanceId } });
        await server.store.prisma.contractGeneratedDocument.update({ where: { id: selectedDocument!.id }, data: { pdfFileId: selectedDocument!.docxFileId } });
        expect((await readContextDetail()).v2Lifecycle.status).toBe("unavailable");
        await server.store.prisma.contractGeneratedDocument.update({ where: { id: selectedDocument!.id }, data: { pdfFileId: selectedDocument!.pdfFileId } });
        const controlledCurrentParty = await server.store.prisma.contractPartySnapshot.findFirst({ where: { contractVersionId: draft.version.id, roleKey: "party_b" }, orderBy: { displayOrder: "asc" } });
        await server.store.prisma.contractPartySnapshot.update({ where: { id: controlledCurrentParty!.id }, data: { businessPartyVersionId: randomUUID() } });
        expect((await readContextDetail()).v2Lifecycle.status).toBe("unavailable");
        await server.store.prisma.contractPartySnapshot.update({ where: { id: controlledCurrentParty!.id }, data: { businessPartyVersionId: controlledCurrentParty!.businessPartyVersionId } });
        const originalVersion = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
        await server.store.prisma.contractVersion.update({ where: { id: draft.version.id }, data: { documentContentFingerprint: "e".repeat(64) } });
        expect((await readContextDetail()).v2Lifecycle.status).toBe("unavailable");
        await server.store.prisma.contractVersion.update({ where: { id: draft.version.id }, data: { documentContentFingerprint: originalVersion!.documentContentFingerprint } });
        await server.store.prisma.contractVersion.update({ where: { id: draft.version.id }, data: { signingSubjectType: "affiliate" } });
        expect((await readContextDetail()).v2Lifecycle.status).toBe("unavailable");
        await server.store.prisma.contractVersion.update({ where: { id: draft.version.id }, data: { signingSubjectType: originalVersion!.signingSubjectType } });
        const technicalContext = await readContextDetail(technical);
        expect(technicalContext.v2Lifecycle).toMatchObject({ status: "ready", sealAction: { eligible: false, enabled: false }, archiveAction: { eligible: false, enabled: false } });
        const newDraftVersion = await server.store.prisma.contractVersion.create({ data: { contractId: draft.contract.id, numericProtocolVersion: 2, versionNo: 2, changeType: "change", status: "draft", signingSubjectType: "draft_unconfirmed", amountCents: 0n, amountYuan: null } });
        const historyContext = await readContextDetail();
        expect(historyContext.v2Lifecycle).toMatchObject({ status: "unavailable", reason: expect.stringContaining("历史版本"), webWriteReleased: false });
        await server.store.prisma.contractVersion.delete({ where: { id: newDraftVersion.id } });
        const legacyContract = await server.store.prisma.contract.create({ data: { projectId: draft.projectId, ownerUserId: "staff", name: "原V1流程只读控制", contractTypeKey: "material_purchase", counterparty: "原供应单位", code: "HT-LEGACY-READ", temporaryCode: "LEGACY-READ" } });
        const legacyVersion = await server.store.prisma.contractVersion.create({ data: { contractId: legacyContract.id, numericProtocolVersion: 1, amountCents: 10000n, amountYuan: null, versionNo: 1, changeType: "original", status: "approved_pending_seal", contractGovernanceVersion: null, signingSubjectType: "our_company", companyEntityVersionId: originalVersion!.companyEntityVersionId, companyEntityIdSnapshot: originalVersion!.companyEntityIdSnapshot, firstSubmittedAt: new Date() } });
        await server.store.prisma.paymentTermsVersion.create({ data: { contractId: legacyContract.id, contractVersionId: legacyVersion.id, versionNo: 1, status: "active" } });
        const legacyDetail = await fetch(`${awaitUrl}/contracts/${legacyContract.id}?versionId=${legacyVersion.id}`, { headers: { ...draft.headers, authorization: `Bearer ${director}` } });
        const legacyBody = await legacyDetail.json();
        expect({ status: legacyDetail.status, actions: legacyBody.availableActionKeys }).toEqual({ status: 200, actions: [] });
        expect(legacyBody).not.toHaveProperty("v2Lifecycle");

      }

      const beforeSealTodo = await fetch(`${await server.app.getUrl()}/me/work-items`, { headers: { ...draft.headers, authorization: `Bearer ${director}` } });
      const sealTodo = await beforeSealTodo.json();
      expect({ status: beforeSealTodo.status, pending: sealTodo.queues?.pending }).toMatchObject({ status: 200, pending: expect.arrayContaining([expect.objectContaining({ businessId: draft.version.id, currentNode: "确认已盖章", nextAction: "核对线下盖章完成后确认" })]) });
      if (contractType === "material_purchase" && !operatingEnabled && handlerRole === "project_staff") {
        server.store.sealCommitOutcome = "return_without_persisting";
        const resolvedButNotPersistedSeal = await confirmSeal();
        expect(resolvedButNotPersistedSeal.status).toBe(201);
        const persistedSealRead = await fetch(`${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: { ...draft.headers, authorization: `Bearer ${director}` } }).then(response => response.json());
        expect(persistedSealRead.v2Lifecycle).toMatchObject({ status: "ready", state: "pending_seal", sealOutcome: { status: "pending", completedAt: null, completedByUserId: null } });
        expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal.complete" } })).toBe(0);
        server.store.sealCommitOutcome = "persist";
        // The next POST is an explicit operator continuation of the same tuple,
        // not an automatic retry inferred from the unknown persistent outcome.
      }
      const sealed = await fetch(`${await server.app.getUrl()}/contracts/${draft.version.id}/seal-confirmation`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${director}` }, body: JSON.stringify(sealConfirmation) });
      const sealResult = await sealed.json();
      expect({ status: sealed.status, body: sealResult }).toMatchObject({ status: 201, body: { status: "seal_approved_pending_archive" } });
      const completedSealDetail = await fetch(`${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: draft.headers }).then(response => response.json());
      expect(completedSealDetail.v2Lifecycle).toMatchObject({ status: "ready", state: "pending_archive", contractVersionId: draft.version.id, approvalInstanceId: secondRound!.id, sealTaskId: sealTask!.id, webWriteReleased: true,
        sealOutcome: { status: "completed", completedByUserId: "director", completedAt: expect.any(String) }, sealAction: { eligible: false, enabled: false }, submitArchiveAction: { eligible: true, enabled: true } });

      expect(completedSealDetail.availableActions).toEqual(expect.arrayContaining([expect.objectContaining({ key: "submit_archive_v2", enabled: true })]));
      if (contractType === "material_purchase" && !operatingEnabled && handlerRole === "project_staff") {
        const detailUrl = `${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`;
        const readCurrent = () => fetch(detailUrl, { headers: draft.headers }).then(response => response.json());
        await server.store.prisma.project.update({ where: { id: draft.projectId }, data: { isActive: false } });
        expect((await readCurrent()).v2Lifecycle).toMatchObject({ status: "ready", state: "pending_archive", archiveAction: { eligible: false, enabled: false, reason: "项目当前不可办理归档" }, submitArchiveAction: { eligible: false, enabled: false, reason: "项目当前不可办理归档" } });
        await server.store.prisma.project.update({ where: { id: draft.projectId }, data: { isActive: true } });
        const originalParticipant = await server.store.prisma.projectParticipatingCompany.findFirst({ where: { projectId: draft.projectId } });
        const originalEnd = originalParticipant!.endedAt;
        await server.store.prisma.projectParticipatingCompany.update({ where: { id: originalParticipant!.id }, data: { endedAt: new Date("2000-01-01T00:00:00.000Z") } });
        expect((await readCurrent()).v2Lifecycle).toMatchObject({ status: "ready", state: "pending_archive", archiveAction: { eligible: false, enabled: false, reason: "签约公司在当前归档日期的项目参与资格已变化" }, submitArchiveAction: { eligible: false, enabled: false, reason: "签约公司在当前归档日期的项目参与资格已变化" } });
        await server.store.prisma.projectParticipatingCompany.update({ where: { id: originalParticipant!.id }, data: { endedAt: originalEnd } });
        expect((await readCurrent()).v2Lifecycle.submitArchiveAction).toMatchObject({ eligible: true, enabled: true });
      }

      expect(await (await confirmSeal()).json()).toEqual(sealResult);
      if (contractType === "material_purchase" && !operatingEnabled && handlerRole === "project_staff") {
        await server.store.prisma.userPosition.create({ data: { userId: "employee", positionId: "comprehensive_director", projectId: null } });
        expect((await confirmSeal({}, employee)).status).toBe(409);
        const anotherActorDetail = await fetch(`${await server.app.getUrl()}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: { ...draft.headers, authorization: `Bearer ${employee}` } }).then(response => response.json());
        expect(anotherActorDetail.v2Lifecycle).toMatchObject({ actorUserId: "employee", sealOutcome: { status: "completed", completedByUserId: "director" }, sealAction: { eligible: false, enabled: false }, archiveAction: { eligible: false, enabled: false } });
      }

      expect((await confirmSeal({ expectedSealTaskId: randomUUID() })).status).toBe(409);
      expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.seal.complete" } })).toBe(1);
      expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.archive_task.create" } })).toBe(1);
      expect(await server.store.prisma.approvalInstance.count({ where: { businessType: "contract_seal" } })).toBe(0);
      const archiveTodoResponse = await fetch(`${await server.app.getUrl()}/me/work-items`, { headers: draft.headers });
      const archiveTodo = await archiveTodoResponse.json();
      expect(archiveTodoResponse.status).toBe(200);
      expect(archiveTodo.queues.pending.filter((item: { businessId: string; type: string }) => item.businessId === draft.version.id && item.type === "archive")).toEqual([expect.objectContaining({ currentNode: "上传双方签章原件", nextAction: "上传双方签章原件（PDF或图片）后提交合同部主管确认", amountText: sourceAmount === null ? "金额待确定" : `${sourceAmount} 元` })]);

      {
        await server.store.prisma.projectMember.create({ data: { projectId: draft.projectId, userId: "finance", positionKey: "finance_staff" } });
        if (archiveInstant) {
          jest.useFakeTimers({ doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
          jest.setSystemTime(new Date(archiveInstant));
          draft.headers.authorization = `Bearer ${await loginTemplateActor(server, "staff")}`;
        }
        if (operatingEnabled) {
          await server.store.prisma.project.update({ where: { id: draft.projectId }, data: { operatingLedgerEffectiveDate: new Date(archiveInstant ? "2026-11-09T00:00:00.000Z" : "2026-11-01T00:00:00.000Z") } });
          const controlledParties = await server.store.prisma.contractPartySnapshot.findMany({ where: { contractVersionId: draft.version.id, roleKey: "party_b" } });
          expect(controlledParties).toEqual([expect.objectContaining({ businessPartyVersionId: contractType === "other" ? null : expect.any(String) })]);
          const affiliateId = randomUUID(), affiliateVersionId = randomUUID();
          await server.store.prisma.projectAffiliateAssignment.create({ data: { projectId: draft.projectId, businessPartyId: affiliateId, businessPartyVersionId: affiliateVersionId, affiliateNameSnapshot: "合成施工企业", affiliateCreditCodeSnapshot: "91310000123456789A", effectiveFrom: new Date("2026-01-01T00:00:00.000Z"), endedAt: null } });
        }
        if (handlerRole === "handler_director") {
          await server.store.prisma.projectMember.delete({ where: { id: staffMembership.id } });
          await server.store.prisma.userPosition.deleteMany({ where: { userId: "staff", positionId: "contract_staff", projectId: null } });
          await server.store.prisma.userPosition.create({ data: { userId: "staff", positionId: "contract_director", projectId: null } });
        }
        if (sourceAmount !== null && sourceAmount !== "0.0000") {
          // Adjacent source is a synthetic persisted draft, not a fabricated
          // commitment result. The real professional-review public service
          // calculates and freezes the coverage before archive reads it.
          const otherContract = await server.store.prisma.contract.create({ data: { projectId: draft.projectId, ownerUserId: "staff", name: "另一份合成材料文书", counterparty: "另一合作单位", temporaryCode: "REVIEW-OTHER", code: null } });
          await server.store.prisma.contractVersion.create({ data: { contractId: otherContract.id, numericProtocolVersion: 1, versionNo: 1, changeType: "original", signingSubjectType: "our_company", amountCents: 20000n, amountYuan: null, amountLimitType: "capped", documentContentRevision: 1 } });
          const economic = server.app.get(ContractEconomicReviewService);
          const prepared = await economic.prepare("staff", { projectId: draft.projectId, leftSourceRef: `contract:${draft.contract.id}`, rightSourceRef: `contract:${otherContract.id}`, relation: "shared_evidence", coverage: [{ scope: "已核对同一批次材料", leftAmountYuan: "6.0000", rightAmountYuan: "8.0000", owner: "right" }], reason: "按真实覆盖部分确认归属", idempotencyKey: randomUUID(), confirmationPassword: server.password });
          const confirmedReview = await economic.decide("director", prepared.id, { revision: prepared.revision, decision: "confirm", confirmationPassword: server.password });
          expect(confirmedReview.status).toBe("confirmed");
        }
        const signedPdf = await PDFDocument.create();
        signedPdf.addPage().drawText("SYNTHETIC BOTH-SIGNED CONTRACT - fake storage boundary");
        const signedBytes = Buffer.from(await signedPdf.save());
        const signedFile = await server.files.uploadPrivateFile({ originalName: "合成双方签章原件.pdf", mimeType: "application/pdf", buffer: signedBytes, sizeBytes: signedBytes.length, uploadedByUserId: "staff" });
        const signedAppendix = await PDFDocument.create(); signedAppendix.addPage().drawText("SYNTHETIC SIGNED APPENDIX");
        const appendixBytes = Buffer.from(await signedAppendix.save());
        const appendixFile = await server.files.uploadPrivateFile({ originalName: "合成双方签章附件.pdf", mimeType: "application/pdf", buffer: appendixBytes, sizeBytes: appendixBytes.length, uploadedByUserId: "staff" });
        const serverUrl = await server.app.getUrl();
        const directorToken = archiveInstant ? await loginTemplateActor(server, "director") : director;
        const directorHeaders = { ...draft.headers, authorization: `Bearer ${directorToken}` };
        const archiveInput = { archiveProtocolVersion: 2, archiveSource: "generated_approval", idempotencyKey: randomUUID(), expectedApprovalInstanceId: secondRound!.id, expectedSealTaskId: sealTask!.id, documentContentRevision: sealConfirmation.documentContentRevision, documentContentFingerprint: sealConfirmation.documentContentFingerprint, fileIds: [signedFile.id, appendixFile.id], confirmedMatchingSignedDocument: true };
        const sendDirectArchive = (body: unknown = archiveInput, headers: Record<string, string> = draft.headers) => fetch(`${serverUrl}/contracts/${draft.version.id}/signed-archive`, { method: "POST", headers, body: JSON.stringify(body) });
        let pendingReviewId: string | null = null;
        if (handlerRole === "project_staff") {
          // Dual-control redline (#515-B2): ordinary contract_staff cannot direct-archive without contract_director confirmation.
          expect((await sendDirectArchive()).status).toBe(403);
          if (!operatingEnabled) {
            const staffGlobalPositions = await server.store.prisma.userPosition.findMany({
              where: { userId: "staff", positionId: "contract_staff" }
            });
            await server.store.prisma.projectMember.delete({ where: { id: staffMembership.id } });
            await server.store.prisma.userPosition.deleteMany({
              where: { userId: "staff", positionId: "contract_staff" }
            });
            expect((await fetch(`${serverUrl}/contracts/${draft.version.id}/signed-archive-submissions`, {
              method: "POST",
              headers: draft.headers,
              body: JSON.stringify({
                expectedApprovalInstanceId: archiveInput.expectedApprovalInstanceId,
                expectedSealTaskId: archiveInput.expectedSealTaskId,
                documentContentRevision: archiveInput.documentContentRevision,
                documentContentFingerprint: archiveInput.documentContentFingerprint,
                fileIds: archiveInput.fileIds,
                confirmedMatchingSignedDocument: true
              })
            })).status).toBe(403);
            expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
            await server.store.prisma.projectMember.create({ data: staffMembership });
            if (staffGlobalPositions.length) {
              await server.store.prisma.userPosition.createMany({ data: staffGlobalPositions });
            }
          }
          const submittedRes = await fetch(`${serverUrl}/contracts/${draft.version.id}/signed-archive-submissions`, {
            method: "POST",
            headers: draft.headers,
            body: JSON.stringify({
              expectedApprovalInstanceId: archiveInput.expectedApprovalInstanceId,
              expectedSealTaskId: archiveInput.expectedSealTaskId,
              documentContentRevision: archiveInput.documentContentRevision,
              documentContentFingerprint: archiveInput.documentContentFingerprint,
              fileIds: archiveInput.fileIds,
              confirmedMatchingSignedDocument: true
            })
          });
          const submittedBody = await submittedRes.json() as { reviewId: string };
          expect({ status: submittedRes.status, body: submittedBody }).toMatchObject({ status: 201, body: { reviewId: expect.any(String) } });
          pendingReviewId = submittedBody.reviewId;
          const directorDetail = await fetch(`${serverUrl}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: directorHeaders }).then(response => response.json());
          expect(directorDetail.v2Lifecycle).toMatchObject({
            status: "ready",
            state: "pending_archive_confirm",
            confirmArchiveAction: { eligible: true, enabled: true },
            returnArchiveAction: { eligible: true, enabled: true }
          });
        }
        const sendArchive = (body: Record<string, unknown> = archiveInput, headers?: Record<string, string>) =>
          handlerRole === "project_staff" && pendingReviewId
            ? fetch(`${serverUrl}/contracts/${draft.version.id}/signed-archive-submissions/${pendingReviewId}/confirm`, {
                method: "POST",
                headers: headers ?? directorHeaders,
                body: JSON.stringify({
                  idempotencyKey: body.idempotencyKey ?? archiveInput.idempotencyKey,
                  confirmedMatchingSignedDocument: true
                })
              })
            : sendDirectArchive(body, headers ?? draft.headers);
        if (!operatingEnabled && handlerRole === "project_staff") {
          const currentRound = await server.store.prisma.approvalInstance.findUnique({ where: { id: secondRound!.id } });
          const nodes = currentRound!.frozenNodes as Prisma.JsonArray;
          const first = nodes[0] as Prisma.JsonObject;
          const source = first.submissionSnapshot as Prisma.JsonObject;
          await server.store.prisma.approvalInstance.update({ where: { id: secondRound!.id }, data: { frozenNodes: nodes.map((node, index) => index === 0 ? { ...first, submissionSnapshot: { ...source, files: [...source.files as Prisma.JsonArray].reverse() } } : node) } });
          const reversedDetail = await fetch(`${serverUrl}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: draft.headers }).then(response => response.json());
          expect(reversedDetail.v2Lifecycle).toMatchObject({ status: "unavailable", archiveAction: { eligible: false, enabled: false } });
          expect((await sendArchive()).status).toBe(409);
          expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
          expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.archive.complete" } })).toBe(0);
          await server.store.prisma.approvalInstance.update({ where: { id: secondRound!.id }, data: { frozenNodes: nodes } });
          expect((await fetch(`${serverUrl}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: directorHeaders }).then(response => response.json())).v2Lifecycle).toMatchObject({ status: "ready", state: "pending_archive_confirm", confirmArchiveAction: { eligible: true, enabled: true } });
        }
        const archiveDocumentId = String(((secondRound!.frozenNodes as Array<Record<string, unknown>>)[0].submissionSnapshot as Record<string, unknown>).generatedDocumentId);
        const archiveDocument = await server.store.prisma.contractGeneratedDocument.findUnique({ where: { id: archiveDocumentId } });
        const originalTrace = archiveDocument!.inputSnapshot as Prisma.JsonObject;
        await server.store.prisma.contractGeneratedDocument.update({ where: { id: archiveDocumentId }, data: { inputSnapshot: { ...originalTrace, documentContentFingerprint: "f".repeat(64) } } });
        expect((await sendArchive()).status).toBe(409);
        expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
        await server.store.prisma.contractGeneratedDocument.update({ where: { id: archiveDocumentId }, data: { inputSnapshot: originalTrace } });
        const readArchiveResult = (key = archiveInput.idempotencyKey) => fetch(`${serverUrl}/contracts/${draft.version.id}/archive-requests/${key}`, { headers: draft.headers });
        const beforeArchiveResult = await readArchiveResult();
        expect({ status: beforeArchiveResult.status, body: await beforeArchiveResult.json() }).toEqual({ status: 200, body: { status: "unknown" } });
        for (const unavailable of ["busy", "missing"] as const) {
          server.store.archiveBindingLockResult = unavailable;
          const locked = await sendArchive();
          const lockedBody = await locked.json();
          expect({ status: locked.status, body: lockedBody }).toMatchObject({ status: unavailable === "busy" ? 409 : 503, body: { message: expect.stringContaining(unavailable === "busy" ? "文件绑定正在办理" : "文件绑定锁结果尚未确认") } });
          if (unavailable === "busy") expect(lockedBody).toMatchObject({ code: "CONTRACT_ARCHIVE_BINDING_BUSY", attemptOutcome: "not_applied" });
          else { expect(lockedBody).not.toHaveProperty("attemptOutcome"); expect(lockedBody).not.toHaveProperty("code"); }

          expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
          expect(await server.store.prisma.contractArchiveEvidenceFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
          expect((await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } }))!.status).toBe("seal_approved_pending_archive");
          expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.archive.complete" } })).toBe(0);
          expect(await (await readArchiveResult()).json()).toEqual({ status: "unknown" });
          const freshRecoveryContext = await fetch(`${serverUrl}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: handlerRole === "project_staff" ? directorHeaders : draft.headers }).then(response => response.json());
          expect(freshRecoveryContext.v2Lifecycle).toMatchObject(
            handlerRole === "project_staff"
              ? { status: "ready", state: "pending_archive_confirm", actorUserId: "director", contractVersionId: draft.version.id,
                  approvalInstanceId: archiveInput.expectedApprovalInstanceId, sealTaskId: archiveInput.expectedSealTaskId, documentContentRevision: archiveInput.documentContentRevision, documentContentFingerprint: archiveInput.documentContentFingerprint,
                  confirmArchiveAction: { eligible: true, enabled: true }, webWriteReleased: true }
              : { status: "ready", state: "pending_archive", actorUserId: "staff", contractVersionId: draft.version.id,
                  approvalInstanceId: archiveInput.expectedApprovalInstanceId, sealTaskId: archiveInput.expectedSealTaskId, documentContentRevision: archiveInput.documentContentRevision, documentContentFingerprint: archiveInput.documentContentFingerprint,
                  archiveAction: { eligible: true, enabled: true }, webWriteReleased: true }
          );

        }
        server.store.archiveBindingLockResult = "available";
        if (!operatingEnabled) {
          server.store.archiveCommitOutcome = "return_without_persisting";
          const uncertain = await sendArchive();
          expect({ status: uncertain.status, body: await uncertain.json() }).toMatchObject({ status: 503, body: { message: expect.stringContaining("归档结果尚未确认") } });
          expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } })).toBe(0);
          expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.archive.complete" } })).toBe(0);
          expect(await (await readArchiveResult()).json()).toEqual({ status: "unknown" });
          const freshRecoveryContext = await fetch(`${serverUrl}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: handlerRole === "project_staff" ? directorHeaders : draft.headers }).then(response => response.json());
          expect(freshRecoveryContext.v2Lifecycle).toMatchObject(
            handlerRole === "project_staff"
              ? { status: "ready", state: "pending_archive_confirm", actorUserId: "director", contractVersionId: draft.version.id,
                  approvalInstanceId: archiveInput.expectedApprovalInstanceId, sealTaskId: archiveInput.expectedSealTaskId, documentContentRevision: archiveInput.documentContentRevision, documentContentFingerprint: archiveInput.documentContentFingerprint,
                  confirmArchiveAction: { eligible: true, enabled: true }, webWriteReleased: true }
              : { status: "ready", state: "pending_archive", actorUserId: "staff", contractVersionId: draft.version.id,
                  approvalInstanceId: archiveInput.expectedApprovalInstanceId, sealTaskId: archiveInput.expectedSealTaskId, documentContentRevision: archiveInput.documentContentRevision, documentContentFingerprint: archiveInput.documentContentFingerprint,
                  archiveAction: { eligible: true, enabled: true }, webWriteReleased: true }
          );

          server.store.archiveCommitOutcome = "persist";
          // This explicit next POST models the operator's new deliberate action;
          // neither the archive service nor its GET re-sends automatically.
        }
        const originalIntentBytes = JSON.stringify(archiveInput);
        const archive = await sendArchive();
        let archiveResult;
        if (operatingEnabled && sourceAmount === "100.0054") {
          // The successful HTTP response body is deliberately discarded, like
          // a response lost at the transport boundary. Only the original-key
          // durable GET supplies the outcome used by the consumer.
          const recoveredResponse = await readArchiveResult();
          const recovered = await recoveredResponse.json();
          expect({ status: recoveredResponse.status, body: recovered }).toMatchObject({ status: 200, body: { status: "archived", intent: archiveInput } });
          archiveResult = recovered.result;
        } else archiveResult = await archive.json();
        expect(JSON.stringify(archiveInput)).toBe(originalIntentBytes);
        expect({ status: archive.status, body: archiveResult }).toMatchObject({ status: 201, body: { contractVersionId: draft.version.id, status: "effective" } });
        if (!operatingEnabled) {
          const durable = (await server.store.prisma.contractArchiveFile.findUnique({ where: { id: archiveResult.archiveId } }))!;
          const response = durable.responseSnapshot as Prisma.JsonObject;
          const corrupted = { ...response, internalProjectReference: "synthetic-other-project-reference" };
          const counts = async () => ({
            archives: await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } }),
            files: await server.store.prisma.contractArchiveEvidenceFile.count({ where: { contractVersionId: draft.version.id } }),
            audits: await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id } })
          });
          const beforeRead = await counts();
          try {
            await server.store.prisma.contractArchiveFile.update({ where: { id: durable.id }, data: { responseSnapshot: corrupted } });
            const lookup = await readArchiveResult();
            const replay = await sendArchive();
            expect({ lookup: await lookup.json(), replay: await replay.json() }).toEqual({
              lookup: { status: "archived", result: archiveResult, requestSha256: durable.requestSha256, intent: archiveInput },
              replay: archiveResult
            });
            expect([lookup.status, replay.status]).toEqual([200, 201]);
            expect((await server.store.prisma.contractArchiveFile.findUnique({ where: { id: durable.id } }))!.responseSnapshot).toEqual(corrupted);
            await server.store.prisma.contractArchiveFile.update({ where: { id: durable.id }, data: {
              responseSnapshot: { ...corrupted, fileIds: [...archiveInput.fileIds].reverse() }
            } });
            expect((await readArchiveResult()).status).toBe(503);
            expect((await sendArchive()).status).toBe(503);
            expect(await counts()).toEqual(beforeRead);
          } finally {
            await server.store.prisma.contractArchiveFile.update({ where: { id: durable.id }, data: { responseSnapshot: response } });
          }
        }
        const archiveReceipt = await readArchiveResult();
        expect({ status: archiveReceipt.status, body: await archiveReceipt.json() }).toMatchObject({ status: 200, body: { status: "archived", result: archiveResult, requestSha256: expect.any(String), intent: archiveInput } });
        expect((await (await readArchiveResult(randomUUID())).json())).toEqual({ status: "unknown" });
        if (handlerRole === "project_staff") {
          expect((await sendDirectArchive({ ...archiveInput, fileIds: [...archiveInput.fileIds].reverse() })).status).toBe(409);
          expect((await sendArchive({ ...archiveInput, idempotencyKey: randomUUID() })).status).toBe(409);
        } else {
          expect((await sendArchive({ ...archiveInput, fileIds: [...archiveInput.fileIds].reverse() })).status).toBe(409);
        }
        server.store.archiveBindingLockResult = "busy";
        const replayArchive = await sendArchive();
        expect({ status: replayArchive.status, body: await replayArchive.json() }).toEqual({ status: 201, body: archiveResult });
        expect(await server.store.prisma.auditLog.count({ where: { businessId: draft.version.id, action: "contract.archive.complete" } })).toBe(1);
        server.store.archiveBindingLockResult = "available";
        const doneTodo = await fetch(`${serverUrl}/me/work-items`, { headers: draft.headers }).then(response => response.json());
        expect(doneTodo.queues.pending.filter((item: { businessId: string; type: string }) => item.businessId === draft.version.id && item.type === "archive")).toEqual([]);
        const detailResponse = await fetch(`${serverUrl}/contracts/${draft.contract.id}`, { headers: draft.headers });
        const detail = await detailResponse.json();
        expect(detail.v2Lifecycle).toMatchObject({ status: "ready", state: "archived", webWriteReleased: false, sealAction: { eligible: false, enabled: false }, archiveAction: { eligible: false, enabled: false } });
        expect(detail.availableActions.some((action: { key: string }) => ["approve_seal", "complete_seal", "upload_archive", "confirm_archive", "upload_final_contract", "confirm_final_contract"].includes(action.key))).toBe(false);
        expect({ status: detailResponse.status, files: detail.archiveFiles }).toMatchObject({ status: 200, files: [
          { archiveRecordId: archiveResult.archiveId, archiveProtocolVersion: 2, displayOrder: 0, fileId: signedFile.id },
          { archiveRecordId: archiveResult.archiveId, archiveProtocolVersion: 2, displayOrder: 1, fileId: appendixFile.id }
        ] });
        const archiveListResponse = await fetch(`${serverUrl}/archives?limit=50`, { headers: draft.headers });
        const archiveList = await archiveListResponse.json();
        expect({ status: archiveListResponse.status, body: archiveList }).toMatchObject({ status: 200, body: { rows: [
          { archiveRecordId: archiveResult.archiveId, archiveProtocolVersion: 2, displayOrder: 0, fileId: signedFile.id, fileSource: "合成双方签章原件.pdf", documentNo: result.formalCode },
          { archiveRecordId: archiveResult.archiveId, archiveProtocolVersion: 2, displayOrder: 1, fileId: appendixFile.id, fileSource: "合成双方签章附件.pdf", documentNo: result.formalCode }
        ], summary: { total: 2, contractArchives: 2 } } });
        const financeToken = await loginTemplateActor(server, "finance");
        const readDetailContext = async (tokenHeaders = draft.headers) => {
          const response = await fetch(`${serverUrl}/contracts/${draft.contract.id}?versionId=${draft.version.id}`, { headers: tokenHeaders });
          const body = await response.json();
          return { status: response.status, context: body.v2Lifecycle, message: body.message };
        };
        const financeHeaders = { ...draft.headers, authorization: `Bearer ${financeToken}` };
        expect(await readDetailContext(financeHeaders)).toMatchObject({ status: 200, context: { status: "ready", state: "archived", actorUserId: "finance" } });
        expect((await fetch(`${serverUrl}/contracts/${draft.version.id}/archive-requests/${archiveInput.idempotencyKey}`, { headers: financeHeaders })).status).toBe(403);
        const assertIncompleteDetail = async (detailStatus: 200 | 400 = 200) => {
          const auditsBefore = await server.store.prisma.auditLog.count();
          expect((await readArchiveResult()).status).toBe(503);
          const expected = detailStatus === 400 ? { status: 400, context: undefined, message: "归档原件清单不完整，请核对原归档记录" } : { status: 200, context: { status: "unavailable", archiveAction: { eligible: false, enabled: false } } };
          expect(await readDetailContext()).toMatchObject(expected);
          expect(await readDetailContext(financeHeaders)).toMatchObject(expected);
          expect(await server.store.prisma.auditLog.count()).toBe(auditsBefore);
        };
        if (!operatingEnabled && handlerRole === "project_staff") {
          const authority = await server.store.prisma.contractArchiveFile.findUnique({ where: { id: archiveResult.archiveId } });
          const frozen = authority!.authoritySnapshot as Prisma.JsonObject;
          const direct = await openDirectPendingDraft(server);
          await server.store.prisma.projectMember.create({ data: { projectId: direct.projectId, userId: "staff", positionKey: "contract_staff" } });
          const reservedKey = archiveInput.idempotencyKey;
          const directUrl = `${direct.base}/contracts/${direct.created.version.id}`;
          const collision = await fetch(`${directUrl}/signed-archive`, { method: "POST", headers: direct.headers, body: JSON.stringify({
            archiveProtocolVersion: 2, archiveSource: "direct_signed", idempotencyKey: reservedKey,
            expectedDraftRevision: 1, expectedInputSha256: "d".repeat(64), fileIds: [randomUUID()],
            confirmedMatchingSignedDocument: true
          }) });
          expect({ status: collision.status, body: await collision.json() })
            .toMatchObject({ status: 409, body: { message: expect.stringContaining("归档标识已用于不同内容") } });
          expect((await fetch(`${directUrl}/archive-requests/${reservedKey}`, { headers: direct.headers })).status).toBe(403);
          expect(await server.store.prisma.contractArchiveFile.count({ where: { contractVersionId: direct.created.version.id } })).toBe(0);
          expect(await server.store.prisma.contractVersion.findUnique({ where: { id: direct.created.version.id } }))
            .toMatchObject({ status: "draft" });
          // A durable source discriminator cannot borrow the other source's proof.
          await server.store.prisma.contractArchiveFile.update({ where: { id: authority!.id }, data: { archiveSource: "direct_signed" } });
          expect((await readArchiveResult()).status).toBe(503);
          await server.store.prisma.contractArchiveFile.update({ where: { id: authority!.id }, data: { archiveSource: "generated_approval" } });
          expect((await readArchiveResult()).status).toBe(200);
          const originalEvidence = await server.store.prisma.contractArchiveEvidenceFile.findFirst({ where: { archiveFileId: authority!.id }, orderBy: { displayOrder: "asc" } });
          await server.store.prisma.contractArchiveEvidenceFile.delete({ where: { id: originalEvidence!.id } });
          await assertIncompleteDetail(400);
          await server.store.prisma.contractArchiveEvidenceFile.create({ data: originalEvidence! });
          await server.store.prisma.contractArchiveFile.update({ where: { id: authority!.id }, data: { authoritySnapshot: { ...frozen, operatingConsequence: { ...(frozen.operatingConsequence as Prisma.JsonObject), mode: "missing_mode" } } } });
          await assertIncompleteDetail();
          await server.store.prisma.contractArchiveFile.update({ where: { id: authority!.id }, data: { authoritySnapshot: frozen } });
          expect(await readDetailContext()).toMatchObject({ status: 200, context: { status: "ready", state: "archived" } });
        }
        for (const [file, bytes] of [[signedFile, signedBytes], [appendixFile, appendixBytes]] as const) {
          const ticketResponse = await fetch(`${serverUrl}/files/${file.id}/download-ticket`, { method: "POST", headers: { ...draft.headers, authorization: `Bearer ${financeToken}` }, body: JSON.stringify({ confirmationPassword: server.password, downloadReason: "核对合同归档原件" }) });
          const ticket = await ticketResponse.json();
          expect({ status: ticketResponse.status, body: ticket }).toMatchObject({ status: 201, body: { fileId: file.id, downloadUrl: expect.any(String) } });
          const download = await fetch(`${serverUrl}${ticket.downloadUrl}`);
          expect(download.status).toBe(200);
          expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
        }
        if (contractType === "material_purchase" && !operatingEnabled && handlerRole === "project_staff" && scenario === "lifecycle") {
          // Revoke the already-authorized actor after issuing both archive tickets.
          // A still-valid URL must recheck current project/file authorization.
          const issued: Array<{ url: string; bytes: Buffer }> = [];
          for (const [file, bytes] of [[signedFile, signedBytes], [appendixFile, appendixBytes]] as const) {
            const response = await fetch(`${serverUrl}/files/${file.id}/download-ticket`, { method: "POST", headers: financeHeaders, body: JSON.stringify({ confirmationPassword: server.password, downloadReason: "核对合同归档原件" }) });
            expect(response.status).toBe(201);
            const payload = await response.json() as { downloadUrl: string };
            expect(Buffer.from(await (await fetch(`${serverUrl}${payload.downloadUrl}`)).arrayBuffer())).toEqual(bytes);
            issued.push({ url: payload.downloadUrl, bytes });
          }
          const modelUser = await server.store.prisma.user.findUniqueOrThrow({ where: { id: "finance" } });
          const outsiderPhone = "13890001234";
          await server.store.prisma.user.create({ data: { ...modelUser, id: randomUUID(), phone: outsiderPhone, role: "employee" } });
          const outsiderLogin = await fetch(`${serverUrl}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: outsiderPhone, password: server.password }) });
          expect(outsiderLogin.status).toBe(201);
          const outsider = await outsiderLogin.json() as { tokens: { accessToken: string } };
          const outsiderHeaders = { ...draft.headers, authorization: `Bearer ${outsider.tokens.accessToken}` };
          const beforeOutsider = server.store.privateStorageReads;
          for (const file of [signedFile, appendixFile]) {
            const denied = await fetch(`${serverUrl}/files/${file.id}/download-ticket`, { method: "POST", headers: outsiderHeaders, body: JSON.stringify({ confirmationPassword: server.password, downloadReason: "核对合同归档原件" }) });
            expect(denied.status).toBe(403);
          }
          expect(server.store.privateStorageReads).toBe(beforeOutsider);
          const whereMember = { userId: "finance" }, wherePosition = { userId: "finance" };
          const members = await server.store.prisma.projectMember.findMany({ where: whereMember });
          const positions = await server.store.prisma.userPosition.findMany({ where: wherePosition });
          expect(positions.length + members.length).toBeGreaterThan(0);
          await server.store.prisma.projectMember.deleteMany({ where: whereMember });
          await server.store.prisma.userPosition.deleteMany({ where: wherePosition });
          try {
            const reads = server.store.privateStorageReads;
            for (const [index, file] of [signedFile, appendixFile].entries()) {
              const denied = await fetch(`${serverUrl}/files/${file.id}/download-ticket`, { method: "POST", headers: financeHeaders, body: JSON.stringify({ confirmationPassword: server.password, downloadReason: "核对合同归档原件" }) });
              expect(denied.status).toBe(403);
              expect((await fetch(`${serverUrl}${issued[index].url}`)).status).toBe(403);
            }
            expect(server.store.privateStorageReads).toBe(reads);
          } finally {
            await server.store.prisma.projectMember.createMany({ data: members });
            await server.store.prisma.userPosition.createMany({ data: positions });
          }
          for (const item of issued) {
            const response = await fetch(`${serverUrl}${item.url}`);
            expect(response.status).toBe(200);
            expect(Buffer.from(await response.arrayBuffer())).toEqual(item.bytes);
          }
        }
        if (contractType === "material_purchase" && !operatingEnabled && handlerRole === "project_staff") {
          await server.store.prisma.project.update({ where: { id: draft.projectId }, data: { operatingLedgerEffectiveDate: new Date("2026-11-01T00:00:00.000Z") } });
          const lateResult = await readArchiveResult();
          expect({ status: lateResult.status, body: await lateResult.json() }).toMatchObject({ status: 200, body: { status: "archived", result: archiveResult } });
          expect(await server.store.prisma.operatingFact.count({ where: { projectId: draft.projectId } })).toBe(0);
          const frozenNotApplicable = await server.store.prisma.contractArchiveFile.findUnique({ where: { id: archiveResult.archiveId } });
          expect(frozenNotApplicable!.authoritySnapshot).toMatchObject({ operatingConsequence: { mode: "not_applicable", operatingLedgerEffectiveDateSnapshot: null, expectedSource: null } });
          await server.store.prisma.projectAffiliateAssignment.create({ data: { projectId: draft.projectId, businessPartyId: randomUUID(), businessPartyVersionId: randomUUID(), affiliateNameSnapshot: "合成施工企业", affiliateCreditCodeSnapshot: "91310000123456789A", effectiveFrom: new Date("2026-01-01T00:00:00.000Z"), endedAt: null } });
          process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "synthetic-source-only-writer-token";
          // Separate, explicit formal replay uses the existing public service.
          // The result GET above did not create or queue this fact.
          await server.app.get(OperatingSourceReplayService).replaySource({ projectId: draft.projectId, sourceType: "contract_version", sourceBusinessId: draft.version.id }, "finance");
          expect(await server.store.prisma.operatingFact.count({ where: { projectId: draft.projectId } })).toBe(1);
          expect(await (await readArchiveResult()).json()).toMatchObject({ status: "archived", result: archiveResult });
          expect((await server.store.prisma.contractArchiveFile.findUnique({ where: { id: archiveResult.archiveId } }))!.authoritySnapshot).toEqual(frozenNotApplicable!.authoritySnapshot);
          expect(await readDetailContext()).toMatchObject({ status: 200, context: { status: "ready", state: "archived" } });
        }
        if (operatingEnabled) {
          const view = await server.app.get(OperatingProjectionService).getProjectView("finance", { projectId: draft.projectId, numericProtocolVersion: 2 });
          expect(view).toMatchObject({ schema: "operating_projection/V2", commitments: { contractCommitmentYuan: sourceAmount === null ? null : sourceAmount === "0.0000" ? "0.0000" : "94.0054", knownContractCommitmentYuan: sourceAmount === null || sourceAmount === "0.0000" ? "0.0000" : "94.0054", unknownContractCommitmentCount: sourceAmount === null ? 1 : 0 } });
          const fact = await server.store.prisma.operatingFact.findFirst({ where: { projectId: draft.projectId, sourceType: "contract_version", sourceBusinessId: draft.version.id } });
          const impact = await server.store.prisma.operatingImpactEntry.findFirst({ where: { factId: fact!.id } });
          const current = await server.store.prisma.contractVersion.findUnique({ where: { id: draft.version.id } });
          const participant = await server.store.prisma.projectParticipatingCompany.findFirst({ where: { projectId: draft.projectId } });
          if (contractType === "material_purchase") {
            expect(current!.companyEntityVersionId).not.toBe(participant!.companyEntityVersionId);
            expect(fact!.sourceSnapshot).not.toHaveProperty("counterpartySnapshotId");
            expect(fact!.sourceSnapshot).not.toHaveProperty("counterpartySubjectId");
          } else {
            expect(current!.companyEntityVersionId).toBe(participant!.companyEntityVersionId);
            expect(fact).toMatchObject({ creditorSubjectKind: "downstream_counterparty", creditorSubjectId: `contract_party_snapshot:${selectedParty!.id}`, sourceSnapshot: { counterpartyVersionId: null, counterpartySnapshotId: selectedParty!.id } });
            expect(await server.store.prisma.businessParty.count({ where: { name: "当单相对方" } })).toBe(0);
            const paperParty = await server.store.prisma.contractPartySnapshot.findUniqueOrThrow({ where: { id: selectedParty!.id } });
            await server.store.prisma.contractPartySnapshot.update({ where: { id: paperParty.id }, data: { snapshot: { name: "归档后替换主体" } } });
            await expect(new ContractOperatingSourceAdapter().readSourceSnapshot(server.store.prisma as never, { projectId: draft.projectId, sourceType: "contract_version", sourceBusinessId: draft.version.id })).rejects.toThrow("相对方冻结来源不一致");
            await server.store.prisma.contractPartySnapshot.update({ where: { id: paperParty.id }, data: { snapshot: paperParty.snapshot } });
          }
          expect(fact).toMatchObject({ numericProtocolVersion: 2, amountCents: null, direction: "neutral", sourceVersion: 1, debtorSubjectKind: "participating_company", debtorSubjectId: current!.companyEntityIdSnapshot,
            sourceSnapshot: { archiveAuthoritySha256: "a".repeat(64), sourceBasisSha256: "b".repeat(64), sourceBasis: { sourceLocator: { sourceVersion: 1 }, versionEvidence: { documentContentRevision: revised.version.documentContentRevision }, subjects: { participation: { companyEntityVersionId: participant!.companyEntityVersionId }, signingIdentity: { company: { id: current!.companyEntityVersionId } } } } } });
          expect(revised.version.documentContentRevision).toBeGreaterThan(1);
          expect(impact).toMatchObject({ numericProtocolVersion: 2, amountCents: null, subjectId: current!.companyEntityIdSnapshot, direction: sourceAmount === null ? "notice" : "increase" });
          expect(fact!.amountYuan === null ? null : new Prisma.Decimal(String(fact!.amountYuan)).toFixed(4)).toBe(sourceAmount === null ? null : sourceAmount === "0.0000" ? "0.0000" : "94.0054");
          expect(await server.store.prisma.operatingFact.count({ where: { projectId: draft.projectId } })).toBe(1);
          expect(await server.store.prisma.operatingImpactEntry.count({ where: { projectId: draft.projectId } })).toBe(1);
          const rereadSource = await new ContractOperatingSourceAdapter().readSourceSnapshot(server.store.prisma as never, { projectId: draft.projectId, sourceType: "contract_version", sourceBusinessId: draft.version.id });
          const { numericFacts, ...frozenSource } = fact!.sourceSnapshot as Prisma.JsonObject;
          expect(numericFacts).toEqual({ protocolVersion: 2, amountState: sourceAmount === null ? "unknown" : "known", amountYuan: sourceAmount === null ? null : sourceAmount === "0.0000" ? "0.0000" : "94.0054" });
          expect(rereadSource!.sourceSnapshot).toEqual(frozenSource);
          expect(await server.store.prisma.operatingFact.count({ where: { projectId: draft.projectId } })).toBe(1);
          expect(await server.store.prisma.operatingImpactEntry.count({ where: { factId: fact!.id } })).toBe(1);
          await server.store.prisma.operatingFact.delete({ where: { id: fact!.id } });
          await assertIncompleteDetail();
          await server.store.prisma.operatingFact.create({ data: fact! });
          await server.store.prisma.operatingImpactEntry.delete({ where: { id: impact!.id } });
          await assertIncompleteDetail();
          await server.store.prisma.operatingImpactEntry.create({ data: impact! });
          await server.store.prisma.operatingImpactEntry.update({ where: { id: impact!.id }, data: { amountYuan: new Prisma.Decimal("0.0001") } });
          const inconsistent = await readArchiveResult();
          expect({ status: inconsistent.status, body: await inconsistent.json() }).toMatchObject({ status: 503, body: { message: expect.stringContaining("经营事实") } });
          expect(await readDetailContext()).toMatchObject({ status: 200, context: { status: "unavailable" } });
          await server.store.prisma.operatingImpactEntry.update({ where: { id: impact!.id }, data: { amountYuan: impact!.amountYuan } });
          expect((await readArchiveResult()).status).toBe(200);
          expect(await readDetailContext(financeHeaders)).toMatchObject({ status: 200, context: { status: "ready", state: "archived" } });
          if (archiveInstant === "2026-11-08T23:30:00+08:00") {
            jest.setSystemTime(new Date("2026-11-09T00:30:00+08:00"));
            draft.headers.authorization = `Bearer ${await loginTemplateActor(server, "staff")}`;
            const reviewOther = await server.store.prisma.contract.create({ data: { projectId: draft.projectId, ownerUserId: "staff", name: "后继实际范围核对材料合同", counterparty: "另一合作单位", temporaryCode: "AFTER-ARCHIVE-REVIEW", code: null } });
            await server.store.prisma.contractVersion.create({ data: { contractId: reviewOther.id, numericProtocolVersion: 1, versionNo: 1, changeType: "original", signingSubjectType: "our_company", amountCents: 20000n, amountYuan: null, amountLimitType: "capped", documentContentRevision: 1, status: "draft" } });
            // Original archive occurred on Beijing day 8; this review is day 9.
            // The original ownership is still valid even if participation ends day 9.
            await server.store.prisma.projectParticipatingCompany.update({ where: { id: participant!.id }, data: { endedAt: new Date("2026-11-09T00:00:00.000Z") } });
            const economic = server.app.get(ContractEconomicReviewService);
            const prepared = await economic.prepare("staff", { projectId: draft.projectId, leftSourceRef: `contract:${draft.contract.id}`, rightSourceRef: `contract:${reviewOther.id}`, relation: "shared_evidence", coverage: [{ scope: "归档后已知重叠材料部分", leftAmountYuan: "0.0010", rightAmountYuan: "0.0010", owner: "right" }], reason: "原合同未知总额保留，仅核对已知重叠部分", idempotencyKey: randomUUID(), confirmationPassword: server.password });
            const contractChecked = await economic.decide("director", prepared.id, { revision: prepared.revision, decision: "confirm", confirmationPassword: server.password });
            expect(contractChecked.status).toBe("pending_finance");
            const confirmed = await economic.decide("finance", prepared.id, { revision: contractChecked.revision, decision: "confirm", confirmationPassword: server.password });
            expect(confirmed.status).toBe("confirmed");
            const reviewFact = await server.store.prisma.operatingFact.findFirst({ where: { sourceType: "contract_economic_review", projectId: draft.projectId } });
            expect(reviewFact).toMatchObject({ occurredAt: new Date("2026-11-08T16:30:00.000Z"), isBeforeOperatingLedgerEffectiveDate: false, debtorSubjectId: current!.companyEntityIdSnapshot, numericProtocolVersion: 2 });
            expect(new Prisma.Decimal(String(reviewFact!.amountYuan)).toFixed(4)).toBe("0.0010");
            const adjusted = await server.app.get(OperatingProjectionService).getProjectView("finance", { projectId: draft.projectId, numericProtocolVersion: 2 });
            expect(adjusted).toMatchObject({ commitments: { contractCommitmentYuan: null, knownContractCommitmentYuan: "-0.0010", unknownContractCommitmentCount: 1 } });
            const reviewFrozen = confirmed.frozenSources as Prisma.JsonArray;
            const tamperedFrozen = reviewFrozen.map(raw => {
              const document = raw as Prisma.JsonObject;
              if (document.ref !== `contract:${draft.contract.id}`) return raw;
              const baseline = document.operatingBaseline as Prisma.JsonObject;
              return { ...document, operatingBaseline: { ...baseline, sourceSnapshot: { ...(baseline.sourceSnapshot as Prisma.JsonObject), archiveAuthoritySha256: "f".repeat(64) } } };
            });
            await server.store.prisma.contractEconomicReview.update({ where: { id: confirmed.id }, data: { frozenSources: tamperedFrozen } });
            await expect(server.app.get(OperatingSourceReplayService).replaySource({ projectId: draft.projectId, sourceType: "contract_economic_review", sourceBusinessId: `${confirmed.id}:contract:${draft.contract.id}` }, "finance")).rejects.toThrow("原经营事实与冻结来源不一致");
            expect(await server.store.prisma.operatingFact.count({ where: { projectId: draft.projectId } })).toBe(2);
            await server.store.prisma.contractEconomicReview.update({ where: { id: confirmed.id }, data: { frozenSources: reviewFrozen } });
            expect((await readArchiveResult()).status).toBe(200);
          }



        }
      }
    } finally {
      if (previousWriteSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
      else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = previousWriteSecret;
      try { await server.app.close(); } finally { if (archiveInstant) jest.useRealTimers(); }
    }
  });
});

type GeneratedSealInput = {
  expectedApprovalInstanceId: string;
  expectedSealTaskId: string;
  documentContentRevision: number;
  documentContentFingerprint: string;
  confirmed: boolean;
};

async function generatedSealWorkItems(
  server: Awaited<ReturnType<typeof createTemplateTestServer>>,
  draft: Awaited<ReturnType<typeof createTask09Draft>>,
  token: string
) {
  const response = await fetch(`${await server.app.getUrl()}/me/work-items`, { headers: { ...draft.headers, authorization: `Bearer ${token}` } });
  const { queues } = await response.json() as { queues: Record<"pending" | "blocked", Array<{ businessId: string }>> };
  const forVersion = (item: { businessId: string }) => item.businessId === draft.version.id;
  return { status: response.status, pending: queues?.pending?.filter(forVersion), blocked: queues?.blocked?.filter(forVersion) };
}

async function assertGeneratedSealWorkItemHidden(
  server: Awaited<ReturnType<typeof createTemplateTestServer>>,
  draft: Awaited<ReturnType<typeof createTask09Draft>>,
  token: string
) {
  expect(await generatedSealWorkItems(server, draft, token)).toEqual({ status: 200, pending: [], blocked: [] });
}

async function assertGeneratedLifecycleWorkItemPending(
  server: Awaited<ReturnType<typeof createTemplateTestServer>>,
  draft: Awaited<ReturnType<typeof createTask09Draft>>,
  token: string,
  phase: "seal" | "archive"
) {
  expect(await generatedSealWorkItems(server, draft, token)).toEqual({
    status: 200, blocked: [], pending: [expect.objectContaining({
      id: `contract-v2-${phase}:${draft.version.id}`, type: "archive",
      currentNode: phase === "seal" ? "确认已盖章" : "上传双方签章原件"
    })]
  });
}

async function assertGeneratedSealWorkItemBlocked(
  server: Awaited<ReturnType<typeof createTemplateTestServer>>,
  draft: Awaited<ReturnType<typeof createTask09Draft>>,
  token: string,
  phase: "seal" | "archive"
) {
  const headers = { ...draft.headers, authorization: `Bearer ${token}` };
  const base = await server.app.getUrl();
  const store = server.store.prisma;
  const contract = await store.contract.findUnique({ where: { id: draft.contract.id } });
  const versionWhere = { contractVersionId: draft.version.id };
  const auditsWhere = { businessId: draft.version.id };
  const taskBefore = await store.contractSealTask.findMany({ where: versionWhere });
  const auditsBefore = await store.auditLog.findMany({ where: auditsWhere });
  expect(await generatedSealWorkItems(server, draft, token)).toEqual({
    status: 200, pending: [], blocked: [expect.objectContaining({
      id: `contract-v2-${phase}:${draft.version.id}`, type: "blocker", targetPath: `/合同管理/${contract!.code}`,
      currentNode: phase === "seal" ? "盖章办理暂不可用" : "归档办理暂不可用", nextAction: "查看合同详情并保留当前资料"
    })]
  });
  const stage = phase === "seal" ? "pending_seal" : "pending_archive";
  for (const [view, expectedVersions] of [["pending_action", []], [stage, [draft.version.id]], ["all", [draft.version.id]]] as const) {
    const response = await fetch(`${base}/contracts/workbench?view=${view}`, { headers });
    const body = await response.json() as { rows?: Array<{ contractVersionId: string }> };
    expect({ view, status: response.status, versions: body.rows?.map(row => row.contractVersionId) }).toEqual({ view, status: 200, versions: expectedVersions });
  }
  const detail = await fetch(`${base}/contracts/${encodeURIComponent(String(contract!.code))}?versionId=${draft.version.id}`, { headers });
  const body = await detail.json();
  expect({ status: detail.status, body }).toMatchObject({ status: 200, body: { contractVersionId: draft.version.id,
    v2Lifecycle: { status: "unavailable", webWriteReleased: false,
      sealAction: { enabled: false }, archiveAction: { enabled: false } } } });
  expect(body.availableActionKeys.filter((key: string) => ["approve_seal", "complete_seal", "confirm_seal_v2", "archive_signed_v2", "upload_archive", "upload_final_contract"].includes(key))).toEqual([]);
  expect(await store.contractSealTask.findMany({ where: versionWhere })).toEqual(taskBefore);
  expect(await store.auditLog.findMany({ where: auditsWhere })).toEqual(auditsBefore);
}

async function exerciseGeneratedSealConfirmation({ server, draft, director, confirmSeal, sealInput, archiveSource, expectedRoundCount, preparationEnabled }: {
  server: Awaited<ReturnType<typeof createTemplateTestServer>>;
  draft: Awaited<ReturnType<typeof createTask09Draft>>;
  director: string;
  confirmSeal: (token: string, patch?: object) => Promise<Response>;
  sealInput: GeneratedSealInput;
  archiveSource: { relationship: "outside" | "upward"; generatedDocumentId: string; signingIdentity: object };
  expectedRoundCount: number;
  preparationEnabled: boolean;
}) {
  const store = server.store.prisma;
  const contractVersionId = draft.version.id;
  const { expectedApprovalInstanceId: approvalInstanceId, expectedSealTaskId: sealTaskId } = sealInput;
  const generated = await store.contractGeneratedDocument.findUnique({ where: { id: archiveSource.generatedDocumentId } });
  const fileIds = [generated!.docxFileId, generated!.pdfFileId];
  const auditCount = (action: string) => store.auditLog.count({ where: { businessId: contractVersionId, action } });
  const installation = { databaseOid: "13000", namespaceOid: "2200", currentRoleOid: "7001", sessionRoleOid: "7001",
    archiveWriterOid: "43001", signedFileAuthorityOid: "43002", archiveReceiptReaderOid: "43003", operatingAuthorityOid: "43004",
    backendPid: 71301, transactionId: "500004" };
  const assertPending = async () => {
    expect(await store.contractSealTask.findUnique({ where: { id: sealTaskId } })).toMatchObject({ status: "in_seal", completedAt: null, completedByUserId: null });
    expect(await store.contractVersion.findUnique({ where: { id: contractVersionId } })).toMatchObject({ status: "approved_pending_seal" });
    expect(await auditCount("contract.seal.complete")).toBe(0);
    expect(await auditCount("contract.archive_task.create")).toBe(0);
  };
  const prove = async (transaction: Prisma.TransactionClient, scope: generatedArchiveInstallation.GeneratedArchiveSealScope) =>
    ({ transaction, scope, installation });
  const nativeSeal = generatedArchiveInstallation.readGeneratedArchiveSealAuthority;
  const nativeQuery = store.$queryRaw;
  let nativeInstallationQualified = true;
  let nativeUpwardInstalled = false;
  let nativeOutsideInstalled = false;
  const priorSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
  const restoreWriteSecret = () => {
    if (priorSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = priorSecret;
  };
  store.$queryRaw = async (raw, ...parameters) => {
    const query = "strings" in raw ? raw : Prisma.sql(raw, ...parameters);
    if (query.strings.join("?").trim().startsWith("/* contract_generated_archive_write_catalog_v1 */")) {
      return [{ ...installation, qualified: nativeInstallationQualified, upwardOperatingQualified: nativeUpwardInstalled, outsideWriteQualified: nativeOutsideInstalled }];
    }
    return nativeQuery(raw, ...parameters);
  };
  const witness = jest.spyOn(generatedArchiveInstallation, "readGeneratedArchiveSealAuthority").mockImplementation(prove);
  try {
    const technicalAssignment = await store.userPosition.create({ data: { userId: "technical", positionId: "comprehensive_director", projectId: null } });
    const technical = await loginTemplateActor(server, "technical");
    expect((await confirmSeal(technical)).status).toBe(403);
    await store.userPosition.delete({ where: { id: technicalAssignment.id } });
    expect((await confirmSeal(director, { expectedSealTaskId: randomUUID() })).status).toBe(409);
    expect((await confirmSeal(director, { documentContentRevision: sealInput.documentContentRevision + 1 })).status).toBe(409);
    expect((await confirmSeal(director, { documentContentFingerprint: "a".repeat(64) })).status).toBe(409);
    expect(witness).not.toHaveBeenCalled();

    const version = await store.contractVersion.findUnique({ where: { id: contractVersionId } });
    await store.contractVersion.update({ where: { id: contractVersionId }, data: { signingSubjectType: "our_company" } });
    expect((await confirmSeal(director)).status).toBe(409);
    await store.contractVersion.update({ where: { id: contractVersionId }, data: { signingSubjectType: version!.signingSubjectType } });
    await store.contract.update({ where: { id: draft.contract.id }, data: { ownerUserId: "employee" } });
    expect((await confirmSeal(director)).status).toBe(409);
    await store.contract.update({ where: { id: draft.contract.id }, data: { ownerUserId: "staff" } });
    expect(witness).not.toHaveBeenCalled();

    const expectProjectConflict = async () => {
      const denied = await confirmSeal(director);
      expect({ status: denied.status, body: await denied.json() }).toMatchObject({
        status: 409, body: { message: expect.stringContaining("当前项目不可办理归档") }
      });
      await assertPending();
    };
    const projectWhere = { id: draft.projectId };
    await store.project.update({ where: projectWhere, data: { isActive: false } });
    try { await expectProjectConflict(); }
    finally { await store.project.update({ where: projectWhere, data: { isActive: true } }); }

    const readProject = store.project.findUnique;
    const wrongProjectId = randomUUID();
    const wrongProject = jest.spyOn(store.project, "findUnique").mockImplementation(async args => {
      const project = await readProject(args);
      const select = (args as typeof args & Pick<Prisma.ProjectFindUniqueArgs, "select">).select;
      return project && args?.where?.id === draft.projectId && select?.id && select?.isActive
        ? { ...project, id: wrongProjectId } : project;
    });
    try { await expectProjectConflict(); }
    finally { wrongProject.mockRestore(); }

    witness.mockImplementationOnce(async (transaction, scope) => ({ transaction, scope: { ...scope, sealTaskId: randomUUID() }, installation }));
    expect((await confirmSeal(director)).status).toBe(503);
    await assertPending();

    witness.mockClear().mockImplementationOnce(prove).mockImplementationOnce(async (transaction, scope) => {
      expect(await transaction.contractSealTask.findUnique({ where: { id: sealTaskId } })).toMatchObject({ status: "completed" });
      expect(await auditCount("contract.seal.complete")).toBe(1);
      expect(await auditCount("contract.archive_task.create")).toBe(1);
      return { transaction, scope, installation: { ...installation, transactionId: "500005" } };
    });
    expect((await confirmSeal(director)).status).toBe(503);
    expect(witness).toHaveBeenCalledTimes(2);
    await assertPending();

    let sourceReads = 0;
    const readFiles = store.fileObject.findMany;
    const fileDrift = jest.spyOn(store.fileObject, "findMany").mockImplementation(async (args) => {
      const files = await readFiles(args);
      if (++sourceReads !== 2) return files;
      return files.map(file => file.id === fileIds[1] ? { ...file, contentSha256: "b".repeat(64) } : file);
    });
    try {
      const denied = await confirmSeal(director);
      expect(sourceReads).toBe(2);
      expect({ status: denied.status, body: await denied.json() }).toMatchObject({ status: 409, body: { message: expect.stringContaining("Word及PDF生成来源已变化") } });
      await assertPending();
    } finally { fileDrift.mockRestore(); }

    let grantReads = 0;
    const readMembership = store.projectMember.findFirst;
    const grantDrift = jest.spyOn(store.projectMember, "findFirst").mockImplementation(async (args) => {
      if (args?.where?.positionKey === "contract_staff" && args.where.userId === "staff" && ++grantReads === 2) {
        await store.projectMember.deleteMany({ where: args.where });
      }
      return readMembership(args);
    });
    try {
      expect((await confirmSeal(director)).status).toBe(409);
      expect(grantReads).toBe(2);
      await assertPending();
    } finally { grantDrift.mockRestore(); }

    const recordAudit = store.auditLog.create;
    const projectDrift = jest.spyOn(store.auditLog, "create").mockImplementation(async args => {
      const record = await recordAudit(args);
      if (args.data.action === "contract.archive_task.create") {
        expect(await store.contractSealTask.findUnique({ where: { id: sealTaskId } })).toMatchObject({ status: "completed" });
        expect(await auditCount("contract.seal.complete")).toBe(1);
        expect(await auditCount("contract.archive_task.create")).toBe(1);
        await store.project.update({ where: projectWhere, data: { isActive: false } });
      }
      return record;
    });
    try {
      await expectProjectConflict();
      expect(await store.project.findUnique({ where: projectWhere })).toMatchObject({ isActive: true });
    } finally { projectDrift.mockRestore(); }

    const failure = jest.spyOn(store.auditLog, "create").mockImplementation(async args => {
      if (args.data.action === "contract.archive_task.create") throw new Error("合成归档待办审计写入失败");
      return recordAudit(args);
    });
    try {
      expect((await confirmSeal(director)).status).toBe(500);
      await assertPending();
    } finally { failure.mockRestore(); }

    const actorDrift = jest.spyOn(store.auditLog, "create").mockImplementation(async args => {
      const record = await recordAudit(args);
      if (args.data.action === "contract.archive_task.create") {
        await store.userPosition.deleteMany({ where: { userId: "director", positionId: "comprehensive_director", projectId: null } });
      }
      return record;
    });
    try {
      expect((await confirmSeal(director)).status).toBe(403);
      await assertPending();
    } finally { actorDrift.mockRestore(); }

    witness.mockImplementation(nativeSeal);
    await store.project.update({ where: projectWhere, data: { operatingLedgerEffectiveDate: new Date("2026-01-01") } });
    expect((await confirmSeal(director)).status).toBe(503);
    await assertPending();
    await store.project.update({ where: projectWhere, data: { operatingLedgerEffectiveDate: null } });
    nativeInstallationQualified = false;
    expect((await confirmSeal(director)).status).toBe(503);
    await assertPending();
    nativeInstallationQualified = true;
    const savedReadiness = (await store.contractVersion.findUniqueOrThrow({ where: { id: contractVersionId } })).readinessSnapshot;
    await store.contractVersion.update({ where: { id: contractVersionId }, data: {
      readinessSnapshot: { ...(savedReadiness as Prisma.JsonObject), sourceSha256: "c".repeat(64) }
    } });
    expect((await confirmSeal(director)).status).toBe(503);
    await assertPending();
    await store.contractVersion.update({ where: { id: contractVersionId }, data: { readinessSnapshot: savedReadiness as Prisma.JsonObject } });
    const duplicateRound = await store.approvalInstance.create({ data: { businessId: contractVersionId,
      businessType: "contract_version", flowType: "contract.approve", status: "in_progress", applicantUserId: "staff",
      currentNodeIndex: 0, frozenNodes: [] } });
    try {
      expect((await confirmSeal(director)).status).toBe(503);
      await assertPending();
    } finally { await store.approvalInstance.delete({ where: { id: duplicateRound.id } }); }
    if (archiveSource.relationship === "upward" || preparationEnabled) {
      nativeUpwardInstalled = archiveSource.relationship === "upward";
      nativeOutsideInstalled = archiveSource.relationship === "outside";
      if (nativeOutsideInstalled) process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "task12-synthetic-write-port";
      await store.project.update({ where: projectWhere, data: { operatingLedgerEffectiveDate: new Date("2026-01-01") } });
    }
    await assertGeneratedLifecycleWorkItemPending(server, draft, director, "seal");
    const staff = await loginTemplateActor(server, "staff");
    const scopedDirector = await store.userPosition.create({
      data: { userId: "staff", positionId: "comprehensive_director", projectId: draft.projectId }
    });
    try { await assertGeneratedSealWorkItemHidden(server, draft, staff); }
    finally { await store.userPosition.delete({ where: { id: scopedDirector.id } }); }
    witness.mockClear();
    const result = { contractVersionId, approvalInstanceId, sealTaskId, status: "seal_approved_pending_archive" };
    const sealed = await confirmSeal(director);
    expect({ status: sealed.status, body: await sealed.json() }).toEqual({ status: 201, body: result });
    expect(witness).toHaveBeenCalledTimes(2);
    for (const [transaction, scope] of witness.mock.calls) {
      expect(transaction).toBe(store);
      expect(scope).toMatchObject({ ...archiveSource, projectId: draft.projectId, contractId: draft.contract.id,
        contractVersionId, approvalInstanceId, sealTaskId, handlerUserId: "staff", actorUserId: "director",
        documentContentRevision: sealInput.documentContentRevision, documentContentFingerprint: sealInput.documentContentFingerprint,
        files: [expect.objectContaining({ fileId: fileIds[0] }), expect.objectContaining({ fileId: fileIds[1] })] });
    }
    const completedTask = await store.contractSealTask.findUnique({ where: { id: sealTaskId } });
    expect(completedTask).toMatchObject({ status: "completed", completedAt: expect.any(Date), completedByUserId: "director" });
    const contract = await store.contract.findUniqueOrThrow({ where: { id: draft.contract.id } });
    const lifecycleUrl = `${await server.app.getUrl()}/contracts/${encodeURIComponent(String(contract.code))}?versionId=${contractVersionId}`;
    const lifecycle = await fetch(lifecycleUrl, { headers: draft.headers });
    expect({ status: lifecycle.status, body: await lifecycle.json() }).toMatchObject({ status: 200, body: {
      v2Lifecycle: { status: "ready", scope: `${archiveSource.relationship}_original`, state: "pending_archive", webWriteReleased: true,
        actorUserId: "staff", contractVersionId, approvalInstanceId, sealTaskId,
        archiveMode: "submit_for_director_confirm",
        submitArchiveAction: { key: "submit_archive_v2", eligible: true, enabled: true } }
    } });
    const archiveHandler = await loginTemplateActor(server, "staff");
    await assertGeneratedLifecycleWorkItemPending(server, draft, archiveHandler, "archive");
    const archiveMembership = await store.projectMember.findFirst({
      where: { userId: "staff", projectId: draft.projectId, positionKey: "contract_staff" }
    });
    expect(archiveMembership).not.toBeNull();
    let archiveRoleRevoked = false;
    witness.mockImplementationOnce(async (transaction, scope) => {
      await store.projectMember.delete({ where: { id: archiveMembership!.id } });
      archiveRoleRevoked = true;
      return prove(transaction, scope);
    });
    try {
      await assertGeneratedSealWorkItemHidden(server, draft, archiveHandler);
      expect(archiveRoleRevoked).toBe(true);
    } finally {
      if (archiveRoleRevoked) await store.projectMember.create({ data: archiveMembership! });
    }
    await assertGeneratedSealWorkItemHidden(server, draft, director);
    await store.contract.update({ where: { id: draft.contract.id }, data: { ownerUserId: "employee" } });
    try { await assertGeneratedSealWorkItemHidden(server, draft, archiveHandler); }
    finally { await store.contract.update({ where: { id: draft.contract.id }, data: { ownerUserId: "staff" } }); }
    nativeInstallationQualified = false;
    try {
      const closed = await fetch(lifecycleUrl, { headers: draft.headers });
      expect({ status: closed.status, body: await closed.json() }).toMatchObject({ status: 200, body: {
        v2Lifecycle: { status: "unavailable", webWriteReleased: false, archiveAction: { enabled: false } }
      } });
      expect(await generatedSealWorkItems(server, draft, archiveHandler)).toEqual({
        status: 200, pending: [], blocked: [expect.objectContaining({
          id: `contract-v2-archive:${draft.version.id}`, type: "blocker"
        })]
      });
    } finally { nativeInstallationQualified = true; }
    if (nativeUpwardInstalled || nativeOutsideInstalled) {
      nativeUpwardInstalled = false;
      nativeOutsideInstalled = false;
      restoreWriteSecret();
      await store.project.update({ where: projectWhere, data: { operatingLedgerEffectiveDate: null } });
    }

    expect(await store.contractVersion.findUnique({ where: { id: contractVersionId } })).toMatchObject({ status: result.status });
    const transfer = await store.auditLog.findFirst({ where: { businessId: contractVersionId, action: "contract.archive_task.create" } });
    expect(transfer).toMatchObject({ metadata: { approvalInstanceId, sealTaskId, handlerUserId: "staff" } });

    witness.mockClear().mockResolvedValue(null);
    await store.project.update({ where: projectWhere, data: { isActive: false } });
    try {
      const repeated = await confirmSeal(director);
      expect({ status: repeated.status, body: await repeated.json() }).toEqual({ status: 201, body: result });
    } finally { await store.project.update({ where: projectWhere, data: { isActive: true } }); }
    expect(witness).not.toHaveBeenCalled();
    expect(await store.contractSealTask.findUnique({ where: { id: sealTaskId } })).toEqual(completedTask);
    expect(await auditCount("contract.seal.complete")).toBe(1);
    expect(await auditCount("contract.archive_task.create")).toBe(1);
    expect(await store.approvalInstance.count({ where: { businessId: contractVersionId } })).toBe(expectedRoundCount);
    expect(await store.contractSealTask.count({ where: { contractVersionId } })).toBe(1);
    expect(await store.contractArchiveFile.count({ where: { contractVersionId } })).toBe(0);
    witness.mockImplementation(prove);
    nativeInstallationQualified = false;
    await exerciseGeneratedArchivePreparation(server, draft, sealInput, fileIds[1], preparationEnabled, installation);
    witness.mockImplementation(nativeSeal);

    if (archiveSource.relationship === "outside") {
      const handler = await loginTemplateActor(server, "staff");
      await assertGeneratedSealWorkItemBlocked(server, draft, handler, "archive");
      await assertGeneratedSealWorkItemHidden(server, draft, director);
      const round = await store.approvalInstance.findUnique({ where: { id: approvalInstanceId } });
      const nodes = round!.frozenNodes as Prisma.JsonArray;
      const first = { ...nodes[0] as Prisma.JsonObject };
      delete first.submissionSnapshot;
      await store.approvalInstance.update({ where: { id: approvalInstanceId }, data: { frozenNodes: [first, ...nodes.slice(1)] } });
      await assertGeneratedSealWorkItemHidden(server, draft, handler);
      await store.approvalInstance.update({ where: { id: approvalInstanceId }, data: { frozenNodes: nodes } });
    }

    const assignment = await store.userPosition.create({ data: { userId: "employee", positionId: "comprehensive_director", projectId: null } });
    const other = await loginTemplateActor(server, "employee");
    expect((await confirmSeal(other)).status).toBe(409);
    await store.userPosition.delete({ where: { id: assignment.id } });
    await store.userPosition.deleteMany({ where: { userId: "director", positionId: "comprehensive_director", projectId: null } });
    expect((await confirmSeal(director)).status).toBe(403);
    expect(await auditCount("contract.seal.complete")).toBe(1);
    expect(await auditCount("contract.archive_task.create")).toBe(1);
    if (preparationEnabled) {
      witness.mockImplementation(nativeSeal);
      await exerciseGeneratedArchiveWriter(server, draft, sealInput, installation, archiveSource.relationship);
    }
  } finally {
    restoreWriteSecret();
    store.$queryRaw = nativeQuery;
    witness.mockRestore();
  }
}

async function exerciseGeneratedArchivePreparation(server: Awaited<ReturnType<typeof createTemplateTestServer>>,
  draft: Awaited<ReturnType<typeof createTask09Draft>>, seal: GeneratedSealInput, generatedPdfId: unknown, preparationEnabled: boolean,
  installation: generatedArchiveInstallation.GeneratedArchiveSealAuthority["installation"]) {
  const store = server.store.prisma;
  const storage = server.app.get(PrivateFileStorage);
  const bucket = storage.bucketName();
  const seedOriginal = async (label: string) => {
    const fileId = randomUUID(), objectKey = `uploads/${fileId}.pdf`;
    const signedPdf = await PDFDocument.create();
    signedPdf.addPage().drawText(label);
    const buffer = Buffer.from(await signedPdf.save());
    const contentSha256 = createHash("sha256").update(buffer).digest("hex");
    const coordinates = { bucket, objectKey, sizeBytes: buffer.length, contentSha256 };
    await store.fileObject.create({ data: { id: fileId, ...coordinates, mimeType: "application/pdf",
      originalName: "双方签章原件.pdf", uploadedByUserId: "staff", storageStatus: "active", supersedesFileObjectId: null } });
    return { fileId, buffer, coordinates };
  };
  const first = await seedOriginal("SYNTHETIC SIGNED ORIGINAL ONE");
  const second = await seedOriginal("SYNTHETIC SIGNED ORIGINAL TWO");
  const url = `${await server.app.getUrl()}/contracts/${draft.version.id}`;
  const body = { archiveProtocolVersion: 2, archiveSource: "generated_approval", idempotencyKey: randomUUID(),
    expectedApprovalInstanceId: seal.expectedApprovalInstanceId, expectedSealTaskId: seal.expectedSealTaskId,
    documentContentRevision: seal.documentContentRevision, documentContentFingerprint: seal.documentContentFingerprint,
    fileIds: [second.fileId, first.fileId], confirmedMatchingSignedDocument: true };
  const archive = (patch: object = {}) => fetch(url + "/signed-archive", { method: "POST", headers: draft.headers,
    body: JSON.stringify({ ...body, ...patch }) });
  const readArchiveState = () => Promise.all([
    store.contractVersion.findUnique({ where: { id: draft.version.id } }),
    store.contractSealTask.findUnique({ where: { id: seal.expectedSealTaskId } }),
    store.contractArchiveFile.count({ where: { contractVersionId: draft.version.id } }),
    store.contractArchiveEvidenceFile.count({ where: { contractVersionId: draft.version.id } }),
    store.auditLog.count({ where: { businessId: draft.version.id } }),
    store.operatingFact.count({ where: { projectId: draft.projectId } }),
    store.operatingImpactEntry.count({ where: { projectId: draft.projectId } })
  ]);
  const before = await readArchiveState();
  const ordinaryReads = server.store.privateStorageReads;
  const writes = server.store.privateStorageWrites;
  const deletes = server.store.privateStorageDeletes;
  const readVersion = jest.spyOn(storage, "readVerifiedVersion");
  const binder = jest.spyOn(generatedArchiveInstallation, "readGeneratedArchiveRequestBinding").mockResolvedValue(null);
  // Dual-control redline (#515-B2): ordinary contract_staff cannot direct-archive; promote handler to contract_director for low-level writer-preparation assertions.
  expect((await archive()).status).toBe(403);
  const promotedDirector = await store.userPosition.create({ data: { userId: "staff", positionId: "contract_director", projectId: null } });
  try {
    if (!preparationEnabled) {
      const denied = await archive();
      expect({ status: denied.status, body: await denied.json() }).toMatchObject({
        status: 503, body: { message: expect.stringContaining("归档资格尚未就绪") }
      });
      expect(readVersion).not.toHaveBeenCalled();
    } else {
      expect((await archive({ expectedSealTaskId: randomUUID() })).status).toBe(409);
      expect((await archive({ fileIds: [generatedPdfId] })).status).toBe(409);
      expect((await archive({ fileIds: [second.fileId, second.fileId] })).status).toBe(400);
      const generated = await store.fileObject.findUnique({ where: { id: String(generatedPdfId) } });
      const where = { id: second.fileId };
      await store.fileObject.update({ where, data: { contentSha256: generated!.contentSha256 } });
      expect((await archive()).status).toBe(409);
      await store.fileObject.update({ where, data: { contentSha256: second.coordinates.contentSha256, uploadedByUserId: "employee" } });
      expect((await archive()).status).toBe(403);
      await store.fileObject.update({ where, data: { uploadedByUserId: "staff" } });
      const assignment = await store.projectAffiliateAssignment.findFirst({ where: { projectId: draft.projectId } });
      await store.projectAffiliateAssignment.update({ where: { id: assignment!.id }, data: { projectId: randomUUID() } });
      expect((await archive()).status).toBe(409);
      await store.projectAffiliateAssignment.update({ where: { id: assignment!.id }, data: { projectId: draft.projectId } });
      expect(readVersion).not.toHaveBeenCalled();

      const missing = await archive();
      expect({ status: missing.status, body: await missing.json() }).toMatchObject({
        status: 503, body: { message: expect.stringContaining("资料文件版本或完整性") }
      });
      const versioned = server.store.table("syntheticPrivateFileVersion");
      const seedVersion = (original: typeof first, objectGeneration: string, buffer = original.buffer) => versioned.create({ data: {
        bucket, objectKey: original.coordinates.objectKey, objectGeneration, base64: buffer.toString("base64")
      } });
      const broken = await seedVersion(second, "signed-original-v2", first.buffer);
      expect((await archive()).status).toBe(503);
      await versioned.delete({ where: { id: broken.id } });
      const unversioned = await seedVersion(second, "null");
      expect((await archive()).status).toBe(503);
      await versioned.delete({ where: { id: unversioned.id } });
      await seedVersion(first, "signed-original-v1");
      const secondVersion = await seedVersion(second, "signed-original-v2");
      await versioned.update({ where: { id: secondVersion.id }, data: { unavailableByVersion: true } });
      const missingPinned = await archive();
      expect({ status: missingPinned.status, body: await missingPinned.json() }).toMatchObject({
        status: 503, body: { message: expect.stringContaining("资料文件版本或完整性") }
      });
      await versioned.update({ where: { id: secondVersion.id }, data: { unavailableByVersion: false } });
      const unbound = await archive();
      expect({ status: unbound.status, body: await unbound.json() }).toMatchObject({
        status: 503, body: { message: expect.stringContaining("归档请求与签章原件的绑定尚未核对") }
      });
      const requestSha256 = createHash("sha256").update(JSON.stringify({
        versionId: draft.version.id, actor: "staff", ...body
      })).digest("hex");
      const originals = [
        { fileId: second.fileId, displayOrder: 0, ...second.coordinates, mimeType: "application/pdf", objectGeneration: "signed-original-v2" },
        { fileId: first.fileId, displayOrder: 1, ...first.coordinates, mimeType: "application/pdf", objectGeneration: "signed-original-v1" }
      ] as const;
      type Binder = typeof generatedArchiveInstallation.readGeneratedArchiveRequestBinding;
      type Witness = NonNullable<Awaited<ReturnType<Binder>>>;
      const prove = (transaction: Prisma.TransactionClient, binding: generatedArchiveInstallation.GeneratedArchiveRequestBinding): Witness => ({
        transaction, installation,
        binding: { ...binding, uploaderUserId: "staff", idempotencyKey: body.idempotencyKey, requestSha256, originals,
          scope: { ...binding.scope, handlerUserId: "staff", actorUserId: "director", projectId: draft.projectId,
            contractId: draft.contract.id, contractVersionId: draft.version.id,
            approvalInstanceId: seal.expectedApprovalInstanceId, sealTaskId: seal.expectedSealTaskId } }
      });
      const rejectsBinding = async () => {
        const denied = await archive();
        expect({ status: denied.status, body: await denied.json() }).toMatchObject({
          status: 503, body: { message: expect.stringContaining("归档请求与签章原件的绑定尚未核对") }
        });
      };
      const mismatches: Array<(value: Witness) => Witness> = [
        proof => ({ ...proof, transaction: { ...proof.transaction } }),
        proof => ({ ...proof, installation: { ...installation, transactionId: "500005" } }),
        proof => ({ ...proof, binding: { ...proof.binding, uploaderUserId: "director" } }),
        proof => ({ ...proof, binding: { ...proof.binding, requestSha256: "0".repeat(64) } }),
        proof => ({ ...proof, binding: { ...proof.binding, idempotencyKey: randomUUID() } }),
        proof => ({ ...proof, binding: { ...proof.binding, scope: { ...proof.binding.scope, projectId: randomUUID() } } }),
        proof => ({ ...proof, binding: { ...proof.binding, scope: { ...proof.binding.scope, approvalInstanceId: randomUUID() } } }),
        proof => ({ ...proof, binding: { ...proof.binding, originals: [originals[1], originals[0]] } }),
        proof => ({ ...proof, binding: { ...proof.binding, originals: [{ ...originals[0], objectGeneration: "stale" }, originals[1]] } })
      ];
      for (const mismatch of mismatches) {
        binder.mockImplementationOnce(async (tx, binding) => mismatch(prove(tx, binding)));
        await rejectsBinding();
      }
      binder.mockImplementation(async (tx, binding) => prove(tx, binding));
      const qualification = jest.mocked(generatedArchiveInstallation.readGeneratedArchiveSealAuthority);
      qualification.mockResolvedValueOnce(null);
      readVersion.mockClear();
      const unqualified = await archive();
      expect({ status: unqualified.status, body: await unqualified.json() }).toMatchObject({
        status: 503, body: { message: expect.stringContaining("盖章交接资格尚未就绪") }
      });
      expect(readVersion).not.toHaveBeenCalled();
      qualification
        .mockImplementationOnce(async (transaction, scope) => ({ transaction, scope, installation }))
        .mockImplementationOnce(async (transaction, scope) => ({
          transaction, scope, installation: { ...installation, signedFileAuthorityOid: "43999" }
        }));
      const drifted = await archive();
      expect({ status: drifted.status, body: await drifted.json() }).toMatchObject({
        status: 503, body: { message: expect.stringContaining("盖章交接资格尚未就绪") }
      });
      readVersion.mockClear();
      const prepared = await archive();
      expect({ status: prepared.status, body: await prepared.json() }).toMatchObject({
        status: 503, body: { message: expect.stringContaining("签章原件已核对") }
      });
      const expectedReads = [
        [second.coordinates], [first.coordinates],
        [{ ...second.coordinates, expectedGeneration: "signed-original-v2" }],
        [{ ...first.coordinates, expectedGeneration: "signed-original-v1" }]
      ];
      expect(readVersion.mock.calls).toEqual(expectedReads);
      readVersion.mockClear();
      expect((await archive()).status).toBe(503);
      expect(readVersion.mock.calls).toEqual(expectedReads);
    }
    const receipt = await fetch(url + "/archive-requests/" + body.idempotencyKey, { headers: draft.headers });
    expect({ status: receipt.status, body: await receipt.json() }).toEqual({ status: 200, body: { status: "unknown" } });
    expect(await readArchiveState()).toEqual(before);
    expect(server.store.privateStorageReads).toBe(ordinaryReads);
    expect(server.store.privateStorageWrites).toBe(writes);
    expect(server.store.privateStorageDeletes).toBe(deletes);

    const fileBase = `${await server.app.getUrl()}/files/${second.fileId}`;
    const ticket = (headers = draft.headers) => fetch(fileBase + "/download-ticket", {
      method: "POST", headers, body: JSON.stringify({ confirmationPassword: server.password, downloadReason: "核对签章原件" })
    });
    await storage.write(second.coordinates.objectKey, second.buffer);
    const early = await ticket();
    expect(early.status).toBe(201);
    const { downloadUrl: earlyUrl } = await early.json() as { downloadUrl: string };
    const appUrl = await server.app.getUrl();
    const capability = () => fetch(fileBase + "/download-ticket-capability", { headers: draft.headers });

    // Simulate a foreign/corrupt store result, without the inside-only mock writer.
    const archiveId = randomUUID();
    const requestSha256 = createHash("sha256").update(JSON.stringify({
      versionId: draft.version.id, actor: "staff", ...body
    })).digest("hex");
    const manifest = [second, first].map(({ fileId, coordinates }, displayOrder) => ({
      fileId, displayOrder, mimeType: "application/pdf", sizeBytes: coordinates.sizeBytes, contentSha256: coordinates.contentSha256
    }));
    const confirmedAt = new Date();
    const persistedVersion = await store.contractVersion.findUniqueOrThrow({ where: { id: draft.version.id } });
    const signingIdentity = (persistedVersion.readinessSnapshot as Prisma.JsonObject).signingIdentity as Prisma.JsonObject;
    const relationship = signingIdentity.relationship;
    await store.contractArchiveFile.createMany({ data: [{ id: archiveId, contractVersionId: draft.version.id,
      archiveProtocolVersion: 2, archiveSource: "generated_approval", status: "confirmed", uploadedByUserId: "staff",
      confirmedByUserId: "staff", confirmedAt, idempotencyKey: body.idempotencyKey, requestSha256,
      approvalInstanceId: seal.expectedApprovalInstanceId, sealTaskId: seal.expectedSealTaskId,
      documentContentRevision: seal.documentContentRevision, documentContentFingerprint: seal.documentContentFingerprint,
      authoritySha256: "a".repeat(64), fileManifestSha256: "b".repeat(64),
      authoritySnapshot: { projectId: draft.projectId, contractId: draft.contract.id, contractVersionId: draft.version.id,
        requestSha256, fileManifestSha256: "b".repeat(64), fileManifest: manifest,
        sourceBasis: { subjects: { signingIdentity } }, operatingConsequence: { mode: "not_applicable" } },
      responseSnapshot: { archiveId, contractVersionId: draft.version.id, status: "effective", fileIds: body.fileIds }
    }] });
    await store.contractArchiveEvidenceFile.createMany({ data: manifest.map(file => ({
      ...file, archiveFileId: archiveId, contractVersionId: draft.version.id
    })) });
    await store.contractVersion.update({ where: { id: draft.version.id }, data: { status: "effective", effectiveAt: confirmedAt } });
    const nativeQuery = store.$queryRaw;
    const catalog = { relationOid: "45001", anchorOid: "43001", ownerOid: "9001", databaseOid: "13000", roleOid: "7001",
      backendPid: 71302, transactionId: "500006", qualified: true };
    let catalogRows: Record<string, unknown>[] = [];
    let catalogDrifts = false;
    let catalogReads = 0;
    let pinRows: Record<string, unknown>[] = [];
    store.$queryRaw = async (raw, ...parameters) => {
      const query = "strings" in raw ? raw : Prisma.sql(raw, ...parameters);
      const sql = query.strings.join("?").trim();
      if (sql.startsWith("/* contract_generated_archive_original_catalog_v1 */")) {
        return ++catalogReads === 2 && catalogDrifts ? [{ ...catalog, transactionId: "500007" }] : catalogRows;
      }
      if (sql.startsWith("/* contract_generated_archive_original_read_v1 */")) {
        expect(query.values).toEqual([catalog.anchorOid, "staff", catalog.relationOid, archiveId, draft.version.id]);
        return pinRows;
      }
      return nativeQuery(raw, ...parameters);
    };
    const lookup = () => fetch(url + "/archive-requests/" + body.idempotencyKey, { headers: draft.headers });
    const assertHeld = async (response: Response, message: string) => {
      expect({ status: response.status, body: await response.json() }).toEqual({
        status: 503, body: { statusCode: 503, error: "Service Unavailable", message: expect.stringContaining(message) }
      });
    };
    try {
      await assertHeld(await lookup(), "归档原件固定版本尚未完整核对");
      const latestBefore = server.store.privateStorageReads;
      const rejectedDownloads = await Promise.all([ticket(), fetch(appUrl + earlyUrl), capability()]);
      expect(rejectedDownloads.map(response => response.status)).toEqual([503, 503, 503]);
      expect(server.store.privateStorageReads).toBe(latestBefore);
      catalogRows = [catalog];
      await assertHeld(await lookup(), "归档原件固定版本尚未完整核对");
      const persisted = await store.contractArchiveEvidenceFile.findMany({
        where: { archiveFileId: archiveId }, orderBy: { displayOrder: "asc" }
      });
      const scope = { protocolVersion: 1, archiveSource: "generated_approval", relationship,
        projectId: draft.projectId, contractId: draft.contract.id, contractVersionId: draft.version.id,
        approvalInstanceId: seal.expectedApprovalInstanceId, sealTaskId: seal.expectedSealTaskId, uploaderUserId: "staff",
        sealConfirmerUserId: "director", idempotencyKey: body.idempotencyKey, requestSha256,
        authoritySha256: "a".repeat(64), fileManifestSha256: "b".repeat(64),
        documentContentRevision: seal.documentContentRevision, documentContentFingerprint: seal.documentContentFingerprint };
      const pins = [second, first].map(({ coordinates }, index) => ({
        ...manifest[index], evidenceId: persisted[index].id, bucket: coordinates.bucket, objectKey: coordinates.objectKey,
        objectGeneration: index === 0 ? "signed-original-v2" : "signed-original-v1", scope
      }));
      for (const corrupt of [
        [...pins].reverse(),
        [{ ...pins[0], scope: { ...scope, idempotencyKey: randomUUID() } }, pins[1]],
        [{ ...pins[0], scope: { ...scope, projectId: randomUUID() } }, pins[1]],
        [{ ...pins[0], objectGeneration: "null" }, pins[1]]
      ]) {
        pinRows = corrupt;
        await assertHeld(await lookup(), "归档原件固定版本尚未完整核对");
      }
      pinRows = pins;
      catalogDrifts = true;
      catalogReads = 0;
      await assertHeld(await lookup(), "归档原件固定版本尚未完整核对");
      catalogDrifts = false;
      readVersion.mockClear();
      const beforeReadback = await readArchiveState();
      const readParent = store.contractArchiveFile.findUnique;
      const wrongSource = jest.spyOn(store.contractArchiveFile, "findUnique").mockImplementation(async args => {
        const row = await readParent(args);
        return row?.id === archiveId ? { ...row, archiveSource: null } : row;
      });
      try {
        await assertHeld(await lookup(), "归档来源的持久结果尚未核对");
        await assertHeld(await ticket(), "归档原件固定版本");
      } finally { wrongSource.mockRestore(); }
      await assertHeld(await lookup(), "归档原件固定版本已核对，正式归档结果尚未确认");
      await assertHeld(await archive(), "归档原件固定版本已核对，正式归档结果尚未确认");
      expect(await readArchiveState()).toEqual(beforeReadback);
      expect(readVersion).not.toHaveBeenCalled();

      const storageVersions = server.store.table("syntheticPrivateFileVersion");
      const originalStorage = { bucket, objectKey: second.coordinates.objectKey, objectGeneration: "signed-original-v2" };
      const storedOriginal = await storageVersions.findFirst({ where: originalStorage })
        ?? await storageVersions.create({ data: { ...originalStorage, base64: second.buffer.toString("base64") } });
      const altered = Buffer.from(second.buffer);
      altered[0] ^= 1;
      await storage.write(second.coordinates.objectKey, altered);
      expect((await capability()).status).toBe(200);
      const issued = await ticket();
      expect(issued.status).toBe(201);
      const payload = await issued.json() as { downloadUrl: string };
      expect(JSON.stringify(payload)).not.toContain(originalStorage.objectGeneration);
      expect(JSON.stringify(payload)).not.toContain(second.coordinates.objectKey);
      const consume = () => fetch(appUrl + payload.downloadUrl);
      const retrieved = await consume();
      expect({ status: retrieved.status, bytes: Buffer.from(await retrieved.arrayBuffer()) }).toEqual({ status: 200, bytes: second.buffer });
      expect(retrieved.headers.get("x-cos-version-id")).toBeNull();
      expect(readVersion.mock.calls).toEqual([[{ ...second.coordinates, expectedGeneration: "signed-original-v2" }]]);
      const successAudit = () => store.auditLog.count({ where: { action: "file.download", businessId: second.fileId } });
      expect(await successAudit()).toBe(1);

      const duplicateId = randomUUID();
      await store.contractArchiveEvidenceFile.createMany({ data: [{ ...persisted[0], id: duplicateId }] });
      try {
        await assertHeld(await ticket(), "归档原件固定版本");
        await assertHeld(await consume(), "归档原件固定版本");
      } finally { await store.contractArchiveEvidenceFile.delete({ where: { id: duplicateId } }); }

      const originalWhere = { id: second.fileId };
      await store.fileObject.update({ where: originalWhere, data: { objectKey: first.coordinates.objectKey } });
      try {
        await assertHeld(await ticket(), "归档原件固定版本");
        await assertHeld(await consume(), "归档原件固定版本");
      } finally { await store.fileObject.update({ where: originalWhere, data: { objectKey: second.coordinates.objectKey } }); }

      readVersion.mockResolvedValueOnce({ buffer: second.buffer, objectGeneration: "different-generation" });
      await assertHeld(await consume(), "资料文件版本或完整性");
      await storageVersions.update({ where: { id: storedOriginal.id }, data: { base64: altered.toString("base64") } });
      await assertHeld(await consume(), "资料文件版本或完整性");
      await storageVersions.delete({ where: { id: storedOriginal.id } });
      await assertHeld(await consume(), "资料文件版本或完整性");

      const userWhere = { id: "staff" };
      await store.user.update({ where: userWhere, data: { isActive: false } });
      try { expect((await consume()).status).toBe(403); }
      finally { await store.user.update({ where: userWhere, data: { isActive: true } }); }
      const memberWhere = { projectId: draft.projectId, userId: "staff" };
      const positionWhere = { userId: "staff" };
      const memberships = await store.projectMember.findMany({ where: memberWhere });
      const assignments = await store.userPosition.findMany({ where: positionWhere });
      await store.projectMember.deleteMany({ where: memberWhere });
      await store.userPosition.deleteMany({ where: positionWhere });
      try {
        expect((await ticket()).status).toBe(403);
        expect((await consume()).status).toBe(403);
      } finally {
        await store.projectMember.createMany({ data: memberships });
        await store.userPosition.createMany({ data: assignments });
      }
      expect(server.store.privateStorageReads).toBe(latestBefore);
      expect(await successAudit()).toBe(1);
    } finally {
      store.$queryRaw = nativeQuery;
      await store.contractArchiveEvidenceFile.deleteMany({ where: { archiveFileId: archiveId } });
      await store.contractArchiveFile.delete({ where: { id: archiveId } });
      await store.contractVersion.update({ where: { id: draft.version.id }, data: { status: "seal_approved_pending_archive", effectiveAt: null } });
    }
  } finally {
    await store.userPosition.delete({ where: { id: promotedDirector.id } });
    binder.mockRestore();
    readVersion.mockRestore();
  }
}

async function exerciseGeneratedArchiveWriter(server: Awaited<ReturnType<typeof createTemplateTestServer>>,
  draft: Awaited<ReturnType<typeof createTask09Draft>>, seal: GeneratedSealInput,
  installation: generatedArchiveInstallation.GeneratedArchiveSealAuthority["installation"], relationship: "outside" | "upward") {
  const store = server.store.prisma;
  const pinStore = server.store.table("generatedArchiveWriterOriginal");
  const completionStore = server.store.table("generatedArchiveWriterCompletion");
  const fileIds: string[] = [];
  const originalGenerations: string[] = [];
  for (const label of ["SIGNED WRITER ORIGINAL A", "SIGNED WRITER ORIGINAL B"]) {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText(label);
    const bytes = Buffer.from(await pdf.save());
    const file = await server.files.uploadPrivateFile({ originalName: "双方签章原件.pdf", mimeType: "application/pdf",
      sizeBytes: bytes.length, uploadedByUserId: "staff", buffer: bytes });
    const actual = await store.fileObject.findUniqueOrThrow({ where: { id: file.id } });
    const objectGeneration = randomUUID();
    await server.store.table("syntheticPrivateFileVersion").create({ data: { bucket: actual.bucket, objectKey: actual.objectKey,
      objectGeneration, base64: bytes.toString("base64") } });
    fileIds.unshift(file.id);
    originalGenerations.unshift(objectGeneration);
  }
  const idempotencyKey = randomUUID();
  const url = `${await server.app.getUrl()}/contracts/${draft.version.id}`;
  const input = { archiveProtocolVersion: 2, archiveSource: "generated_approval", idempotencyKey,
    expectedApprovalInstanceId: seal.expectedApprovalInstanceId, expectedSealTaskId: seal.expectedSealTaskId,
    documentContentRevision: seal.documentContentRevision, documentContentFingerprint: seal.documentContentFingerprint,
    fileIds, confirmedMatchingSignedDocument: true };
  const archive = (body = input) => fetch(url + "/signed-archive", { method: "POST", headers: draft.headers, body: JSON.stringify(body) });
  // Dual-control redline (#515-B2): ordinary contract_staff cannot direct-archive; promote handler to contract_director for writer-qualification assertions.
  expect((await archive()).status).toBe(403);
  const promotedWriterDirector = await store.userPosition.create({ data: { userId: "staff", positionId: "contract_director", projectId: null } });
  const lookup = () => fetch(url + "/archive-requests/" + idempotencyKey, { headers: draft.headers });
  const project = { id: draft.projectId };
  const archiveWhere = { contractVersionId: draft.version.id };
  const source = { sourceType: "contract_version", sourceBusinessId: draft.version.id };
  const auditWhere = { businessId: draft.version.id, action: "contract.archive.complete" };
  const nativeQuery = store.$queryRaw;
  const nativeExecute = store.$executeRaw;
  let writerAvailable = true;
  let writerQualified = true;
  let upwardOperatingInstalled = false;
  let outsideOperatingInstalled = false;
  let rejectImpactWrite = false;
  const priorSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
  const syntheticSecret = "task12-synthetic-write-port";
  let nativeBindingMatches = true;
  const ledgerDate = "2026-01-01";
  const catalog = { relationOid: "45001", anchorOid: "43001", ownerOid: "9001", databaseOid: "13000", roleOid: "7001",
    backendPid: 71302, transactionId: "500006", qualified: true };
  let markerAvailable = true;
  let markerQualified = true;
  let completionReads = 0;
  store.$queryRaw = async (raw, ...parameters) => {
    const query = "strings" in raw ? raw : Prisma.sql(raw, ...parameters);
    const sql = query.strings.join("?").replace(/\s+/gu, " ").trim();
    if (sql.startsWith("/* contract_generated_archive_write_catalog_v1 */")) {
      return writerAvailable ? [{ ...installation, qualified: writerQualified, upwardOperatingQualified: upwardOperatingInstalled, outsideWriteQualified: outsideOperatingInstalled }] : [];
    }
    if (sql.startsWith("/* contract_generated_upward_operating_activation_v1 */")) {
      const archive = await store.contractArchiveFile.findUniqueOrThrow({ where: { id: String(query.values.at(-1)) } });
      const frozen = archive.authoritySnapshot as Prisma.JsonObject;
      const version = await store.contractVersion.findUniqueOrThrow({ where: { id: archive.contractVersionId } });
      expect(version.status).toBe("seal_approved_pending_archive");
      expect(await pinStore.count({ where: { archiveId: archive.id } })).toBe(fileIds.length);
      return upwardOperatingInstalled ? [{ mode: "internal_reference_only", projectId: draft.projectId,
        contractVersionId: version.id, archiveId: archive.id, requestSha256: archive.requestSha256, authoritySha256: archive.authoritySha256,
        sourceBasisSha256: nativeBindingMatches ? frozen.sourceBasisSha256 : "9".repeat(64), approvalInstanceId: archive.approvalInstanceId, sealTaskId: archive.sealTaskId,
        archivedAt: (archive.confirmedAt as Date).toISOString(), operatingLedgerEffectiveDateSnapshot: ledgerDate }] : [];
    }
    if (sql.startsWith('SELECT * FROM public."appendOperatingFactThroughService"(')) {
      expect(outsideOperatingInstalled).toBe(true);
      expect(query.values.slice(-2)).toEqual(["staff", syntheticSecret]);
      const fields = ["id", "projectId", "sourceType", "sourceBusinessId", "sourceVersion", "sourceBusinessCode", "occurredAt",
        "confirmedAt", "affiliateAssignmentId", "affiliateBusinessPartyVersionId", "affiliateNameSnapshot", "affiliateCreditCodeSnapshot",
        "operatingLedgerEffectiveDateSnapshot", "isBeforeOperatingLedgerEffectiveDate", "historicalTakeoverBatchId", "factKind",
        "operatingLevel", "evidenceLevel", "amountCents", "currencyCode", "direction", "debtorSubjectKind", "debtorSubjectId",
        "creditorSubjectKind", "creditorSubjectId", "approvedPayerSubjectKind", "approvedPayerSubjectId", "actualPayerSubjectKind",
        "actualPayerSubjectId", "payeeSubjectKind", "payeeSubjectId", "costBearingCompanySubjectKind", "costBearingCompanySubjectId",
        "subjectSnapshot", "sourceSnapshot", "basisSnapshot", "entryKind", "adjustsFactId", "idempotencyKey", "confirmedByUserId",
        "status", "paymentExecutionId", "fundExecutionId", "fundExecutionCaseId", "numericProtocolVersion", "amountYuan"];
      const data = Object.fromEntries(fields.map((key, index) => [key, query.values[index]]));
      expect(data).toMatchObject({ ...source, projectId: draft.projectId, numericProtocolVersion: 2, amountCents: null,
        factKind: "downstream_contract", debtorSubjectKind: "construction_enterprise", creditorSubjectKind: "downstream_counterparty" });
      const stored = await store.contractArchiveFile.findFirst({ where: archiveWhere });
      expect(stored).toBeTruthy();
      expect(await pinStore.count({ where: { archiveId: stored?.id } })).toBe(fileIds.length);
      expect(await store.contractVersion.findUnique({ where: { id: draft.version.id } })).toMatchObject({ status: "effective" });
      return [await server.store.table("operatingFact").create({ data: { ...data, id: data.id ?? randomUUID(), recordedByUserId: "staff",
        subjectSnapshot: JSON.parse(String(data.subjectSnapshot)), sourceSnapshot: JSON.parse(String(data.sourceSnapshot)),
        basisSnapshot: JSON.parse(String(data.basisSnapshot)), amountYuan: data.amountYuan == null ? null : new Prisma.Decimal(String(data.amountYuan))
      } })];
    }
    if (sql.startsWith('SELECT * FROM public."appendOperatingImpactThroughService"(')) {
      expect(outsideOperatingInstalled).toBe(true);
      expect(query.values.slice(-2)).toEqual(["staff", syntheticSecret]);
      const fields = ["id", "factId", "projectId", "sourceType", "sourceBusinessId", "sourceImpactKey", "idempotencyKey",
        "impactKind", "amountCents", "direction", "subjectRole", "subjectKind", "subjectId", "costCategoryCode", "fundPurpose",
        "description", "impactSnapshot", "paymentExecutionId", "fundExecutionId", "fundExecutionCaseId", "executionAllocationLineId",
        "numericProtocolVersion", "amountYuan"];
      const data = Object.fromEntries(fields.map((key, index) => [key, query.values[index]]));
      expect(data).toMatchObject({ ...source, projectId: draft.projectId, numericProtocolVersion: 2, amountCents: null,
        impactKind: "contract_commitment_reference", sourceImpactKey: "contract_commitment_reference", subjectRole: "debtor",
        subjectKind: "construction_enterprise" });
      if (rejectImpactWrite) throw new Error("合成承诺影响写入失败");
      return [await server.store.table("operatingImpactEntry").create({ data: { ...data, id: data.id ?? randomUUID(),
        impactSnapshot: JSON.parse(String(data.impactSnapshot)), amountYuan: data.amountYuan == null ? null : new Prisma.Decimal(String(data.amountYuan)),
        createdAt: new Date()
      } })];
    }
    if (sql.startsWith("/* contract_generated_archive_original_catalog_v1 */")) return [catalog];
    if (sql.startsWith("/* contract_generated_archive_original_read_v1 */")) {
      expect(query.values).toEqual([catalog.anchorOid, "staff", catalog.relationOid, expect.any(String), draft.version.id]);
      return pinStore.findMany({ where: { archiveId: query.values[3] }, orderBy: { displayOrder: "asc" } });
    }
    if (sql.startsWith("/* contract_generated_archive_completion_relation_v1 */")) {
      return [{ relationOid: markerAvailable ? "45002" : null }];
    }
    if (sql.startsWith("/* contract_generated_archive_completion_read_v1 */")) {
      completionReads++;
      expect(query.values.slice(-2)).toEqual(["45002", expect.any(String)]);
      const marker = markerQualified ? await completionStore.findUnique({ where: { archiveId: query.values.at(-1) } }) : null;
      return marker ? [{ completion: marker.completion }] : [];
    }
    return nativeQuery(raw, ...parameters);
  };
  type CommandPin = { evidenceId: string; bucket: string; objectKey: string; objectGeneration: string };
  const append = jest.fn(async (archiveId: string, pins: CommandPin[]) => {
    const persisted = await store.contractArchiveFile.findUniqueOrThrow({ where: { id: archiveId } });
    const contract = await store.contract.findUniqueOrThrow({ where: { id: draft.contract.id } });
    const version = await store.contractVersion.findUniqueOrThrow({ where: { id: persisted.contractVersionId } });
    const task = await store.contractSealTask.findUniqueOrThrow({ where: { id: seal.expectedSealTaskId } });
    const files = await store.contractArchiveEvidenceFile.findMany({ where: { archiveFileId: persisted.id }, orderBy: { displayOrder: "asc" } });
    expect(pins.map(pin => pin.evidenceId)).toEqual(files.map(file => file.id));
    expect(pins.map(pin => pin.objectGeneration)).toEqual(originalGenerations);
    expect(files.map(file => file.fileId)).toEqual(fileIds);
    expect(version.status).toBe("seal_approved_pending_archive");
    const scope = { protocolVersion: 1, archiveSource: "generated_approval",
      relationship: version.signingSubjectType === "affiliate" ? "outside" : "upward",
      projectId: contract.projectId, contractId: contract.id, contractVersionId: version.id,
      approvalInstanceId: task.approvalInstanceId, sealTaskId: task.id, uploaderUserId: contract.ownerUserId,
      sealConfirmerUserId: task.completedByUserId, idempotencyKey: persisted.idempotencyKey, requestSha256: persisted.requestSha256,
      authoritySha256: persisted.authoritySha256, fileManifestSha256: persisted.fileManifestSha256,
      documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint };
    await pinStore.createMany({ data: pins.map((pin, i) => ({
      ...pin, archiveId, fileId: files[i].fileId, displayOrder: files[i].displayOrder,
      mimeType: files[i].mimeType, sizeBytes: files[i].sizeBytes, contentSha256: files[i].contentSha256, scope
    })) });
  });
  const captureCompletion = async (archiveId: string) => {
    const persisted = await store.contractArchiveFile.findUniqueOrThrow({ where: { id: archiveId } });
    const activated = await store.contractVersion.findUniqueOrThrow({ where: { id: persisted.contractVersionId } });
    const pins = await pinStore.findMany({ where: { archiveId }, orderBy: { displayOrder: "asc" } });
    expect(activated.status).toBe("effective");
    expect(await store.auditLog.count({ where: { businessId: activated.id, action: "contract.archive.complete" } })).toBe(1);
    const fact = outsideOperatingInstalled ? await store.operatingFact.findFirst({ where: source }) : null;
    const impact = outsideOperatingInstalled ? await store.operatingImpactEntry.findFirst({ where: source }) : null;
    if (outsideOperatingInstalled) {
      expect(fact?.id).toBeTruthy();
      expect(impact?.factId).toBe(fact?.id);
    }
    const operatingReceipt = fact && impact
      ? { policy: "outside_downstream_commitment", operatingLedgerEffectiveDateSnapshot: ledgerDate, operatingFactId: fact.id, operatingImpactId: impact.id }
      : upwardOperatingInstalled ? { policy: "upward_internal_reference", operatingLedgerEffectiveDateSnapshot: ledgerDate }
        : { policy: "operating_ledger_not_enabled" };
    await completionStore.create({ data: { archiveId, completion: {
      protocolVersion: 1, ...operatingReceipt,
      archiveId, projectId: draft.projectId, contractId: draft.contract.id, contractVersionId: activated.id,
      approvalInstanceId: persisted.approvalInstanceId, sealTaskId: persisted.sealTaskId,
      uploaderUserId: persisted.uploadedByUserId, idempotencyKey: persisted.idempotencyKey,
      requestSha256: persisted.requestSha256, authoritySha256: persisted.authoritySha256,
      fileManifestSha256: persisted.fileManifestSha256, archivedAt: (persisted.confirmedAt as Date).toISOString(),
      evidenceIds: pins.map(pin => pin.evidenceId), originals: pins.map(pin => ({
        fileId: pin.fileId, displayOrder: pin.displayOrder, mimeType: pin.mimeType, sizeBytes: pin.sizeBytes,
        contentSha256: pin.contentSha256, bucket: pin.bucket, objectKey: pin.objectKey, objectGeneration: pin.objectGeneration
      }))
    } } });
  };
  const appendCompletion = jest.fn(captureCompletion);
  store.$executeRaw = async query => {
    if (!query.strings.join("?").trim().startsWith("/* contract_generated_archive_write_command_v1 */")) return nativeExecute(query);
    const [archiveId, phase, payload] = query.values;
    expect(typeof archiveId).toBe("string");
    if (phase === "originals") await append(String(archiveId), JSON.parse(String(payload)) as CommandPin[]);
    else {
      expect(phase).toBe("completion");
      expect(payload).toBe("[]");
      await appendCompletion(String(archiveId));
    }
    return 1;
  };
  const counts = () => Promise.all([
    store.contractArchiveFile.count({ where: archiveWhere }), store.contractArchiveEvidenceFile.count({ where: archiveWhere }),
    pinStore.count(), completionStore.count(), store.auditLog.count({ where: auditWhere }),
    store.operatingFact.count({ where: source }), store.operatingImpactEntry.count({ where: source })
  ]);
  const expectRolledBack = async () => {
    expect(await counts()).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(await store.contractVersion.findUnique({ where: { id: draft.version.id } })).toMatchObject({ status: "seal_approved_pending_archive", effectiveAt: null });
    expect(await (await lookup()).json()).toEqual({ status: "unknown" });
  };
  const ordinaryReads = server.store.privateStorageReads;
  const storageWrites = server.store.privateStorageWrites;
  try {
    await store.project.update({ where: project, data: { operatingLedgerEffectiveDate: new Date("2026-01-01") } });
    expect((await archive()).status).toBe(503);
    expect(append).not.toHaveBeenCalled();
    await expectRolledBack();
    if (relationship === "outside") {
      upwardOperatingInstalled = true;
      expect((await archive()).status).toBe(503);
      expect(append).not.toHaveBeenCalled();
      await expectRolledBack();
      upwardOperatingInstalled = false;
    }
    await store.project.update({ where: project, data: { operatingLedgerEffectiveDate: null } });

    writerQualified = false;
    expect((await archive()).status).toBe(503);
    expect(append).not.toHaveBeenCalled();
    await expectRolledBack();
    writerQualified = true;

    const readFiles = store.fileObject.findMany;
    const tampered = jest.spyOn(store.fileObject, "findMany").mockImplementation(async args => {
      const rows = await readFiles(args);
      return rows.map(file => file.id === fileIds[0] ? { ...file, objectKey: "different-stored-object" } : file);
    });
    try {
      expect((await archive()).status).toBe(503);
      expect(append).not.toHaveBeenCalled();
      await expectRolledBack();
    } finally { tampered.mockRestore(); }

    const record = store.auditLog.create;
    const failedAudit = jest.spyOn(store.auditLog, "create").mockImplementation(async args => {
      if (args.data.action === "contract.archive.complete") throw new Error("合成正式归档审计失败");
      return record(args);
    });
    try {
      expect((await archive()).status).toBe(500);
      expect(append).toHaveBeenCalledTimes(1);
      expect(appendCompletion).not.toHaveBeenCalled();
      await expectRolledBack();
    } finally { failedAudit.mockRestore(); }

    appendCompletion.mockImplementationOnce(async archiveId => {
      await captureCompletion(archiveId);
      await store.project.update({ where: project, data: { operatingLedgerEffectiveDate: new Date("2026-01-01") } });
    });
    expect((await archive()).status).toBe(503);
    await expectRolledBack();
    expect(await store.project.findUnique({ where: project })).toMatchObject({ operatingLedgerEffectiveDate: null });

    appendCompletion.mockResolvedValueOnce(undefined);
    expect((await archive()).status).toBe(503);
    await expectRolledBack();

    if (relationship === "upward") {
      upwardOperatingInstalled = true;
      await store.project.update({ where: project, data: { operatingLedgerEffectiveDate: new Date(ledgerDate) } });
      // The in-memory store does not apply the database's nullable column defaults.
      await store.contractVersion.update({ where: { id: draft.version.id }, data: { supersedesVersionId: null } });
      nativeBindingMatches = false;
      expect((await archive()).status).toBe(503);
      await expectRolledBack();
      nativeBindingMatches = true;
    }
    if (relationship === "outside") {
      outsideOperatingInstalled = true;
      await store.project.update({ where: project, data: { operatingLedgerEffectiveDate: new Date(ledgerDate) } });
      await store.contractVersion.update({ where: { id: draft.version.id }, data: {
        supersedesVersionId: null, companyEntityIdSnapshot: null, companyEntityVersionId: null
      } });
      await store.contract.update({ where: { id: draft.contract.id }, data: { companyEntityId: null } });
      delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
      expect((await archive()).status).toBe(503);
      await expectRolledBack();
      process.env.OPERATING_LEDGER_DB_WRITE_SECRET = syntheticSecret;
      rejectImpactWrite = true;
      const failedImpact = await archive();
      expect({ status: failedImpact.status, body: await failedImpact.json() }).toMatchObject({ status: 500 });
      await expectRolledBack();
      rejectImpactWrite = false;
    }
    server.store.archiveCommitOutcome = "throw_after_persisting";
    const recovered = await archive();
    const result = await recovered.json() as { archiveId: string };
    expect({ status: recovered.status, result }).toEqual({ status: 201, result: { archiveId: expect.any(String),
      contractVersionId: draft.version.id, status: "effective", fileIds } });
    expect(server.store.archiveCommitSignalLosses).toBe(1);
    expect(await counts()).toEqual([1, 2, 2, 1, 1, Number(outsideOperatingInstalled), Number(outsideOperatingInstalled)]);
    if (relationship === "upward") expect(await completionStore.findUnique({ where: { archiveId: result.archiveId } })).toMatchObject({
      completion: { policy: "upward_internal_reference", operatingLedgerEffectiveDateSnapshot: ledgerDate }
    });
    expect(await store.contractVersion.findUnique({ where: { id: draft.version.id } })).toMatchObject({ status: "effective", effectiveAt: expect.any(Date) });

    const pinnedReads = server.store.pinnedPrivateStorageReads;
    const generated = await store.contractGeneratedDocument.findMany({ where: archiveWhere });
    writerAvailable = false;
    const priorCompletionReads = completionReads;
    markerAvailable = false;
    expect((await lookup()).status).toBe(503);
    expect(completionReads).toBe(priorCompletionReads);
    markerAvailable = true;
    markerQualified = false;
    expect((await lookup()).status).toBe(503);
    expect(completionReads).toBe(priorCompletionReads + 1);
    markerQualified = true;
    if (relationship === "upward") {
      const marker = await completionStore.findUnique({ where: { archiveId: result.archiveId } });
      const completion = marker?.completion as Prisma.JsonObject;
      await completionStore.update({ where: { archiveId: result.archiveId }, data: {
        completion: { ...completion, operatingLedgerEffectiveDateSnapshot: "2026-01-02" }
      } });
      expect((await lookup()).status).toBe(503);
      await completionStore.update({ where: { archiveId: result.archiveId }, data: { completion } });
      const unexpectedFact = await server.store.table("operatingFact").create({ data: { ...source, projectId: randomUUID() } });
      try { expect((await lookup()).status).toBe(503); }
      finally { await server.store.table("operatingFact").delete({ where: { id: unexpectedFact.id } }); }
    }
    expect(await (await lookup()).json()).toMatchObject({ status: "archived", result });
    const currentContract = await store.contract.findUniqueOrThrow({ where: { id: draft.contract.id } });
    const archivedDetail = await fetch(`${await server.app.getUrl()}/contracts/${encodeURIComponent(String(currentContract.code))}?versionId=${draft.version.id}`,
      { headers: draft.headers });
    const detail = await archivedDetail.json();
    expect({ status: archivedDetail.status, body: detail }).toMatchObject({ status: 200, body: {
      v2Lifecycle: { status: "ready", state: "archived", webWriteReleased: false,
        sealAction: { enabled: false }, archiveAction: { enabled: false } }
    } });
    if (relationship === "upward") expect(detail.baseInfo).toContainEqual({
      label: "对上内部依据", value: "我方公司：本项目我方参与公司；施工企业：本项目实际施工企业"
    });
    expect(await (await archive()).json()).toEqual(result);
    expect((await archive({ ...input, fileIds: [...fileIds].reverse() })).status).toBe(409);
    expect(append).toHaveBeenCalledTimes(5);
    expect(appendCompletion).toHaveBeenCalledTimes(3);
    expect(await counts()).toEqual([1, 2, 2, 1, 1, Number(outsideOperatingInstalled), Number(outsideOperatingInstalled)]);
    expect(await store.contractGeneratedDocument.findMany({ where: archiveWhere })).toEqual(generated);
    expect(server.store.pinnedPrivateStorageReads).toBe(pinnedReads);
    expect(server.store.privateStorageReads).toBe(ordinaryReads);
    expect(server.store.privateStorageWrites).toBe(storageWrites);
    if (relationship === "outside") {
      const fact = await store.operatingFact.findFirst({ where: source });
      const impact = await store.operatingImpactEntry.findFirst({ where: source });
      const adapter = new ContractOperatingSourceAdapter();
      const sourceSnapshot = await adapter.readSourceSnapshot(store as unknown as Prisma.TransactionClient, {
        projectId: draft.projectId, ...source
      });
      if (!sourceSnapshot) throw new Error("已归档表外承诺缺少重放来源");
      expect(adapter.toOperatingFactInput(sourceSnapshot)).toMatchObject({ entryKind: "original", input: {
        idempotencyKey: fact?.idempotencyKey, subjects: { creditor: { kind: "downstream_counterparty", id: fact?.creditorSubjectId } },
        impacts: [{ impactKind: "contract_commitment_reference", idempotencyKey: impact?.idempotencyKey,
          description: "表外原合同承诺，不形成成本或应付" }]
      } });
      expect(await completionStore.findUnique({ where: { archiveId: result.archiveId } })).toMatchObject({ completion: {
        policy: "outside_downstream_commitment", operatingLedgerEffectiveDateSnapshot: ledgerDate,
        operatingFactId: fact?.id, operatingImpactId: impact?.id
      } });
      await server.store.table("operatingFact").update({ where: { id: fact?.id }, data: { creditorSubjectId: randomUUID() } });
      expect((await lookup()).status).toBe(503);
      await server.store.table("operatingFact").update({ where: { id: fact?.id }, data: { creditorSubjectId: fact?.creditorSubjectId } });
      await server.store.table("operatingImpactEntry").update({ where: { id: impact?.id }, data: { impactKind: "project_cost" } });
      expect((await lookup()).status).toBe(503);
    }
  } finally {
    await store.userPosition.delete({ where: { id: promotedWriterDirector.id } });
    server.store.archiveCommitOutcome = "persist";
    if (priorSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = priorSecret;
    store.$queryRaw = nativeQuery;
    store.$executeRaw = nativeExecute;
  }
}

/** Existing lifecycle cases now use valid inside subject facts, not unfinished upward provenance. */
function approvalNoticeIntents(server: Awaited<ReturnType<typeof createTemplateTestServer>>, approvalInstanceId: string) {
  return server.store.prisma.auditLog.findMany({
    where: { businessType: "contract_v2_inside_duty_notification", businessId: approvalInstanceId, action: "queued" }
  });
}

async function saveInsideTask12Draft(server: Awaited<ReturnType<typeof createTemplateTestServer>>, draft: Awaited<ReturnType<typeof createTask09Draft>>, contractType: string, layoutId: string, controlledCounterparty = false) {
  const companyId = randomUUID(), companyVersionId = randomUUID(), joiningVersionId = controlledCounterparty ? randomUUID() : companyVersionId;
  const partyId = randomUUID(), partyVersionId = randomUUID();
  if (controlledCounterparty) {
    await server.store.prisma.businessParty.create({ data: { id: partyId, status: "active" } });
    await server.store.prisma.businessPartyVersion.create({ data: { id: partyVersionId, businessPartyId: partyId, versionNo: 1, snapshot: { name: "当单相对方" } } });
  }
  await server.store.prisma.companyEntity.create({ data: { id: companyId, isActive: true, dataStatus: "complete", currentVersionNo: controlledCounterparty ? 2 : 1 } });
  await server.store.prisma.companyEntityVersion.create({ data: { id: companyVersionId, companyEntityId: companyId, versionNo: controlledCounterparty ? 2 : 1, name: "当前选择我方公司", unifiedSocialCreditCode: "91310000123456789X", registeredAddress: "合成地址" } });
  if (controlledCounterparty) await server.store.prisma.companyEntityVersion.create({ data: { id: joiningVersionId, companyEntityId: companyId, versionNo: 1, name: "加入项目时公司名", unifiedSocialCreditCode: "91310000123456789X", registeredAddress: "加入时地址" } });
  await server.store.prisma.projectParticipatingCompany.create({ data: { projectId: draft.projectId, companyEntityId: companyId, companyEntityVersionId: joiningVersionId, companyNameSnapshot: "加入项目时公司名", companyCreditCodeSnapshot: "91310000123456789X", effectiveFrom: new Date("2026-01-01"), endedAt: null } });
  const original = await fetch(`${draft.base}/workbench`, { headers: draft.headers }).then(r => r.json());
  const saved = await fetch(draft.base, { method: "PUT", headers: { ...draft.headers, "x-contract-draft-lease": draft.leaseToken }, body: JSON.stringify({
    idempotencyKey: randomUUID(), saveKind: "manual", expectedRevision: original.version.draftRevision, changedSections: ["draft", "parties"],
    draft: { numericProtocolVersion: 2, companyEntityId: companyId, draftData: { contractName: "表内正式主体合成合同", contractBasics: { businessType: contractType, relationship: "inside", amountBasis: "tax_inclusive", invoiceStatus: "pending" } }, clauses: [], pricingNature: "unit_price", amountSource: "bill_sum", layoutTemplateVersionId: layoutId, taxFacts: { invoiceType: null, taxMode: "single_rate", defaultTaxRatePercent: null, source: "contract_document" } },
    parties: [{ roleKey: "party_b", displayOrder: 0, ...(controlledCounterparty ? { businessPartyVersionId: partyVersionId, snapshot: {} } : { snapshot: { name: "当单相对方" } }) }], bills: original.bills.map((b: { billKey: string; revision: number }) => ({ billKey: b.billKey, expectedRevision: b.revision, numericProtocolVersion: 2, rows: [] })), paymentTerms: null, attachments: [], negotiationDocuments: { referencedGeneratedDocumentIds: [] }
  }) });
  return saved;
}
