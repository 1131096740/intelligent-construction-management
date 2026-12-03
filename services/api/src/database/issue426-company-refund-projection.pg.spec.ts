import { randomUUID } from "node:crypto";
import * as bcrypt from "bcryptjs";
import { PrismaService } from "./prisma.service";
import { assertOrderedIssue333Database } from "../../test-support/ordered-issue333-fixture";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { JwtTokenService } from "../auth/jwt-token.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { ClearingReconciliationReaderService } from "../clearing/clearing-reconciliation-reader.service";
import { createOperatingSourceRegistry } from "../operating-ledger/operating-ledger.module";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { PAYMENT_EXECUTION_SOURCE_TYPE } from "../payment/payment-operating-source.adapter";
import { PaymentRefundService } from "../payment/payment-refund.service";

const run = process.env.ISSUE426_COMPANY_REFUND_RUN === "1" ? describe : describe.skip;
run("issue 426 actual company refund projection on isolated PostgreSQL", () => {
  let prisma: PrismaService;
  let application: PrismaService;
  beforeAll(async () => {
    const raw = process.env.ISSUE426_COMPANY_REFUND_DATABASE_URL;
    if (!raw) throw new Error("ISSUE426_COMPANY_REFUND_DATABASE_REQUIRED");
    prisma = new PrismaService({ datasources: { db: { url: assertOrderedIssue333Database(raw) } } });
    const applicationUrl = process.env.ISSUE426_COMPANY_REFUND_APP_DATABASE_URL;
    if (applicationUrl) {
      const owner = new URL(raw), app = new URL(applicationUrl);
      if (app.protocol !== owner.protocol || app.hostname !== owner.hostname || app.port !== owner.port || app.pathname !== owner.pathname ||
          app.username === owner.username || app.searchParams.get("sslmode") !== "require" || app.searchParams.get("sslaccept") !== "strict" ||
          app.searchParams.get("sslcert") !== owner.searchParams.get("sslcert")) throw new Error("ISSUE426_RESTRICTED_APPLICATION_DATABASE_REQUIRED");
    }
    application = applicationUrl ? new PrismaService({ datasources: { db: { url: applicationUrl } } }) : prisma;
    const secret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    if (!secret || !/^[a-f0-9]{64}$/u.test(secret)) throw new Error("ISSUE426_ISOLATED_LEDGER_SECRET");
    await prisma.$executeRaw`INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash") VALUES (1, public.crypt(${secret}, public.gen_salt('bf'))) ON CONFLICT ("id") DO NOTHING`;
  });
  afterAll(async () => { if (application && application !== prisma) await application.$disconnect(); await prisma?.$disconnect(); });
  async function seedProject(scope: string, projectName: string, creditCode: string) {
    const enabledAt = new Date("2026-10-01T00:00:00.000Z");
    const checkedAt = new Date("2026-11-01T00:00:00.000Z");
    const maker = await prisma.user.create({ data: { name: "合成结算经办" } });
    const reviewer = await prisma.user.create({ data: { name: "合成结算复核", isActive: true } });
    const reader = await prisma.user.create({ data: { name: "合成财务主管", isActive: true } });
    const project = await prisma.project.create({
      data: { code: `XM-418-${scope.toUpperCase()}`, name: projectName, isActive: true }
    });
    const finance = await prisma.position.upsert({
      where: { key: "finance_director" }, update: {},
      create: { key: "finance_director", name: "财务主管" }
    });
    await prisma.userPosition.create({
      data: { userId: reader.id, positionId: finance.id, projectId: project.id }
    });
    await prisma.projectRosterMember.create({ data: { projectId: project.id, userId: reader.id } });
    const enterprise = await prisma.businessParty.create({
      data: { name: "合成施工企业", normalizedName: `issue418-${scope}-enterprise`, createdByUserId: maker.id }
    });
    const enterpriseVersion = await prisma.businessPartyVersion.create({
      data: {
        businessPartyId: enterprise.id, versionNo: 1,
        snapshot: { name: enterprise.name }, createdByUserId: maker.id
      }
    });
    const affiliate = await prisma.projectAffiliateAssignment.create({
      data: {
        projectId: project.id, businessPartyId: enterprise.id, businessPartyVersionId: enterpriseVersion.id,
        affiliateNameSnapshot: enterprise.name, effectiveFrom: enabledAt,
        changeReason: "合成结算投影验收", assignedByUserId: maker.id
      }
    });
    const company = await prisma.companyEntity.create({
      data: { name: "合成参与公司", isActive: true, unifiedSocialCreditCode: creditCode }
    });
    const companyVersion = await prisma.companyEntityVersion.create({
      data: {
        companyEntityId: company.id, versionNo: 1, name: company.name,
        unifiedSocialCreditCode: company.unifiedSocialCreditCode,
        isActive: true, action: "create", actorUserId: maker.id
      }
    });
    await prisma.companyEntity.update({
      where: { id: company.id }, data: { currentVersionNo: companyVersion.versionNo }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        projectId: project.id, companyEntityId: company.id, companyEntityVersionId: companyVersion.id,
        companyNameSnapshot: companyVersion.name, companyCreditCodeSnapshot: companyVersion.unifiedSocialCreditCode,
        effectiveFrom: enabledAt,
        changeReason: "合成结算投影验收", addedByUserId: maker.id
      }
    });
    await prisma.project.update({
      where: { id: project.id }, data: { operatingLedgerEffectiveDate: enabledAt }
    });
    const counterparty = await prisma.businessParty.create({
      data: { name: "合成劳务公司", normalizedName: `issue418-${scope}-counterparty`, createdByUserId: maker.id }
    });
    const counterpartyVersion = await prisma.businessPartyVersion.create({
      data: {
        businessPartyId: counterparty.id, versionNo: 1,
        snapshot: { name: counterparty.name }, createdByUserId: maker.id
      }
    });

    const replay = new OperatingSourceReplayService(
      prisma, new OperatingLedgerService(prisma), createOperatingSourceRegistry()
    );

    const hash = "a".repeat(64);
    async function file(name: string, mimeType = "application/pdf", uploader = maker.id) {
      const row = await prisma.fileObject.create({ data: {
        bucket: "private-local", objectKey: `issue418-${scope}/${name}`, originalName: name, mimeType,
        sizeBytes: 128, uploadedByUserId: uploader, contentSha256: hash, storageStatus: "active"
      } });
      return row.id;
    }
    const signature = await prisma.handwrittenSignatureVersion.create({ data: {
      userId: reviewer.id, fileId: await file("signature.png", "image/png", reviewer.id),
      contentSha256: hash, source: "canvas"
    } });
    const frozen = {
      projectId: project.id, affiliateAssignmentId: affiliate.id,
      affiliateBusinessPartyVersionId: enterpriseVersion.id, affiliateNameSnapshot: enterprise.name,
      requestFingerprint: hash, recordedByUserId: maker.id, status: "confirmed",
      confirmedByUserId: reviewer.id, confirmedAt: checkedAt,
      confirmationSignatureVersionId: signature.id, confirmationSignatureFileId: signature.fileId,
      confirmationSignatureSha256: hash
    };
    function confirmedRecord(recordedByRoleKey: string) {
      return { ...frozen, recordedByRoleKey, idempotencyKey: randomUUID(), confirmationActionId: randomUUID() };
    }

    return { checkedAt, maker, reviewer, reader, project, enterprise, enterpriseVersion, affiliate,
      company, companyVersion, counterparty, counterpartyVersion, replay, file, confirmedRecord, hash, creditCode };
  }

  it("未参与项目的我方公司真实收退款，按实际账户进入公司台账并保留权限", async () => {
    if (application !== prisma) {
      const roles = await application.$queryRaw<Array<{ currentUser: string; sessionUser: string }>>`SELECT current_user AS "currentUser", session_user AS "sessionUser"`;
      expect(roles).toHaveLength(1);
      expect(roles[0].currentUser).toBe(roles[0].sessionUser);
      expect(roles[0].currentUser).not.toBe("jg_task01_owner");
    }
    const { checkedAt, maker, reviewer, reader, project, company, companyVersion, counterparty, counterpartyVersion, replay, file } =
      await seedProject("refund426", "合成跨公司退款项目", "913100000000000018");
    const finance = await prisma.position.findUniqueOrThrow({ where: { key: "finance_director" } });
    await prisma.userPosition.create({ data: { userId: reader.id, positionId: finance.id } });
    const password = "Synthetic426Password!";
    await prisma.user.update({ where: { id: reader.id }, data: { passwordHash: await bcrypt.hash(password, 4) } });
    const receiver = await prisma.companyEntity.create({ data: { name: "合成乙收款公司", isActive: true, unifiedSocialCreditCode: "91440300708461136T" } });
    await prisma.companyEntityVersion.create({ data: { companyEntityId: receiver.id, versionNo: 1, name: receiver.name,
      unifiedSocialCreditCode: receiver.unifiedSocialCreditCode, isActive: true, action: "create", actorUserId: maker.id } });
    const account = await prisma.registeredFundAccount.create({ data: { kind: "company", companyEntityId: receiver.id, scopeKey: `company:${receiver.id}` } });
    await prisma.fundAccountBalanceRegistration.create({ data: { accountId: account.id, version: 1, kind: "opening", status: "confirmed",
      balanceYuan: "0.0000", asOfDate: "2026-11-01", evidenceReference: "隔离初始对账", reconciliationNote: "合成核对", reason: "合成期初",
      idempotencyKey: randomUUID(), payloadFingerprint: "a".repeat(64), createdByUserId: reader.id, confirmedByUserId: reader.id, confirmedAt: checkedAt } });
    const contract = await prisma.contract.create({ data: { projectId: project.id, companyEntityId: company.id, companyEntityName: company.name,
      code: "HT-426-REFUND", name: "合成退款合同", contractTypeKey: "labor_subcontract", counterparty: counterparty.name } });
    const version = await prisma.contractVersion.create({ data: { contractId: contract.id, changeType: "original", status: "effective", versionNo: 1,
      amountCents: 12000n, numericProtocolVersion: 1, effectiveAt: checkedAt, signingSubjectType: "our_company",
      companyEntityVersionId: companyVersion.id, companyEntityIdSnapshot: company.id, companyEntityNameSnapshot: company.name,
      draftData: {}, templateSnapshot: {}, clauseSnapshot: [] } });
    await prisma.contractPartySnapshot.create({ data: { contractVersionId: version.id, roleKey: "party_b", displayOrder: 1,
      businessPartyVersionId: counterpartyVersion.id, snapshot: { name: counterparty.name } } });
    const terms = await prisma.paymentTermsVersion.create({ data: { contractId: contract.id, contractVersionId: version.id, versionNo: 1,
      status: "effective", originalText: "合成付款" } });
    const request = await prisma.paymentRequest.create({ data: { projectId: project.id, contractId: contract.id, contractVersionId: version.id,
      paymentTermsVersionId: terms.id, code: "PAY-426-REFUND", sourceType: "contract_advance", status: "paid",
      requestedAmountCents: 12000n, approvedAmountCents: 12000n, paidAmountCents: 12000n, paymentSubjectType: "our_company" } });
    const payment = await prisma.paymentExecution.create({ data: { paymentRequestId: request.id, amountCents: 12000n, paidAt: checkedAt,
      idempotencyKey: randomUUID(), paymentSubjectType: "our_company", companyEntityIdSnapshot: company.id,
      companyEntityNameSnapshot: company.name, companyEntityCreditCodeSnapshot: "913100000000000018",
      executedByUserId: reviewer.id, voucherFileId: await file("426-payment.pdf") } });
    await prisma.$transaction(tx => replay.appendConfirmedSourceIfEnabledInTransaction(tx,
      { projectId: project.id, sourceType: PAYMENT_EXECUTION_SOURCE_TYPE, sourceBusinessId: payment.id }, reviewer.id));
    await new PaymentRefundService(application, new AuditService()).recordRefund(request.id, payment.id, reader.id,
      { amountCents: "2000", accountId: account.id, receivedAt: "2026-11-20", reason: "合成退款", evidenceReference: "隔离凭据", idempotencyKey: randomUUID() });
    const audit = new AuditService();
    const projection = new OperatingProjectionService(application, new ProjectVisibilityService(application),
      new ClearingReconciliationReaderService(application, new CompanyRoleResolverService(application)), audit, new AuthService(application, new JwtTokenService(), audit));
    const projectView = await projection.getProjectView(reader.id, { projectId: project.id });
    const payerView = await projection.getProjectView(reader.id, { projectId: project.id, companyEntityId: company.id });
    const receiverView = await projection.getCompanyView(reader.id, { companyEntityId: receiver.id });
    expect(projectView.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(payerView.actualFunds.confirmedProjectOutflowsCents).toBe("12000");
    expect(receiverView.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    const detail = await projection.getProjectDetailPage(reader.id, { projectId: project.id, sourceType: "payment_execution_refund" });
    expect(detail.items).toContainEqual(expect.objectContaining({ subjectLabel: receiver.name, signedImpactCents: "2000" }));
    expect(JSON.stringify(detail.items)).not.toContain(account.id);
    const exported = await projection.exportView(reader.id, { scopeKind: "project", projectId: project.id, sourceType: "payment_execution_refund" }, password, "project_operating_ledger_detail");
    let csv = "";
    for await (const chunk of exported.stream) csv += String(chunk);
    expect(csv).toContain(receiver.name);
    expect(csv).toContain("20.00");
    expect(csv).not.toContain(account.id);
    await expect(projection.getProjectDetailPage(maker.id, { projectId: project.id })).rejects.toThrow();
    expect(await prisma.projectParticipatingCompany.count({ where: { projectId: project.id, companyEntityId: receiver.id } })).toBe(0);
    expect(await prisma.paymentExecutionRefund.count({ where: { paymentExecutionId: payment.id } })).toBe(1);
  });

});
