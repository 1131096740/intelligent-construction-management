import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { JwtTokenService } from "../auth/jwt-token.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const LIVE_PG16_ENABLED = process.env.SELF_OPERATED_PR1_E2E_PG16_RUN === "1";

export function assertDisposableSelfOperatedE2eDatabaseUrl(
  value: string | undefined
): string {
  if (!value || process.env.NODE_ENV === "production") {
    throw new Error(
      "PR 1 自营总包 E2E 测试必须连接非生产本机 PostgreSQL 16 测试库"
    );
  }
  const url = new URL(value);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  ) {
    throw new Error("PR 1 自营总包 E2E 测试拒绝非本机数据库目标");
  }
  return url.toString();
}

describe("self-operated general contractor PR 1 E2E target guard", () => {
  it("rejects production or non-local database URLs", () => {
    expect(() =>
      assertDisposableSelfOperatedE2eDatabaseUrl(
        "postgresql://user:pass@example.com/prod"
      )
    ).toThrow("PR 1 自营总包 E2E 测试拒绝非本机数据库目标");
    expect(() => assertDisposableSelfOperatedE2eDatabaseUrl(undefined)).toThrow(
      "PR 1 自营总包 E2E 测试必须连接非生产本机 PostgreSQL 16 测试库"
    );
  });
});

interface HttpJsonResponse<T = Record<string, unknown>> {
  status: number;
  body: T;
}

const describePg16 = LIVE_PG16_ENABLED ? describe : describe.skip;

describePg16(
  "PR 1 自营总包真实 PG16 (jiangkong_runtime) HTTP 端到端联调验收",
  () => {
    jest.setTimeout(120_000);

    it("贯通空白项目绑定自营总包、一步自动开账、参与公司保护、准备金/争议无挂靠参数成功、表外/对上/清分硬拦截及已有外部项目零回归", async () => {
      assertDisposableSelfOperatedE2eDatabaseUrl(process.env.DATABASE_URL);
      const ownerUrl = assertDisposableSelfOperatedE2eDatabaseUrl(
        process.env.SELF_OPERATED_PR1_E2E_OWNER_URL
      );

      const ownerDb = new PrismaClient({
        datasources: { db: { url: ownerUrl } }
      });
      await ownerDb.$connect();

      const app = await NestFactory.create(AppModule, { logger: ["error"] });
      app.useGlobalPipes(createApiValidationPipe());
      app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
      await app.listen(0, "127.0.0.1");
      const address = app.getHttpServer().address();
      if (!address || typeof address === "string") {
        throw new Error("Failed to bind ephemeral HTTP port");
      }
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const requestJson = async <T = Record<string, unknown>>(
        token: string,
        method: "GET" | "POST" | "PATCH" | "DELETE",
        path: string,
        payload?: unknown
      ): Promise<HttpJsonResponse<T>> => {
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(payload !== undefined
              ? { "Content-Type": "application/json" }
              : {})
          },
          ...(payload !== undefined ? { body: JSON.stringify(payload) } : {})
        });
        const text = await res.text();
        let body: unknown = {};
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            body = { raw: text };
          }
        }
        return { status: res.status, body: body as T };
      };

      const readMessage = (body: Record<string, unknown>): string => {
        const msg = body.message;
        if (Array.isArray(msg)) return msg.join("；");
        return typeof msg === "string" ? msg : JSON.stringify(body);
      };

      try {
        const runtimePrisma = app.get(PrismaService);
        const jwtTokens = app.get(JwtTokenService);

        // 1. 确认运行时连接身份为严格非超级用户 jiangkong_runtime
        const [identity] = await runtimePrisma.$queryRaw<
          Array<{ actor: string; superuser: boolean }>
        >`
          SELECT current_user::text AS actor, rolsuper AS superuser
          FROM pg_roles WHERE rolname = current_user
        `;
        expect(identity).toEqual({
          actor: "jiangkong_runtime",
          superuser: false
        });

        // 2. 种子基础岗位、用户、两家我方公司、一家外部施工企业、凭证文件与两个空白项目
        const suffix = randomBytes(3).toString("hex");
        const passwordHash = await hash(`SelfOpE2e!${suffix}`, 10);

        const ensurePosition = (key: string, name: string) =>
          ownerDb.position.upsert({
            where: { key },
            update: {},
            create: { key, name }
          });

        const posChairman = await ensurePosition("chairman", "董事长");
        const posFinanceDirector = await ensurePosition(
          "finance_director",
          "财务主管"
        );
        const posFinanceStaff = await ensurePosition("finance_staff", "出纳");
        const posContractDirector = await ensurePosition(
          "contract_director",
          "合同主管"
        );
        const posContractStaff = await ensurePosition(
          "contract_staff",
          "合同员"
        );

        let phoneSeq = 9100001;
        const makeUser = async (
          name: string,
          globalPositionIds: string[]
        ) => {
          const id = randomUUID();
          phoneSeq += 1;
          const phone = `139${String(phoneSeq).padStart(8, "0")}`;
          await ownerDb.user.create({
            data: {
              id,
              phone,
              passwordHash,
              name: `${name}-${suffix}`,
              isActive: true,
              mustChangePassword: false
            }
          });
          for (const positionId of globalPositionIds) {
            await ownerDb.userPosition.create({
              data: { id: randomUUID(), userId: id, positionId, projectId: null }
            });
          }
          const token = jwtTokens.signAccessToken({
            id,
            phone,
            name: `${name}-${suffix}`
          });
          return { id, token };
        };

        const chairman = await makeUser("董事长自营验收", [posChairman.id]);
        const projectFinance = await makeUser("项目财务自营验收", [
          posFinanceStaff.id,
          posFinanceDirector.id
        ]);
        const projectContract = await makeUser("项目合同自营验收", [
          posContractStaff.id,
          posContractDirector.id
        ]);

        const createCompany = async (name: string, creditCode: string) => {
          const companyId = randomUUID();
          const versionId = randomUUID();
          await ownerDb.companyEntity.create({
            data: {
              id: companyId,
              name: `${name}-${suffix}`,
              unifiedSocialCreditCode: creditCode,
              currentVersionNo: 1,
              isActive: true,
              dataStatus: "complete"
            }
          });
          await ownerDb.companyEntityVersion.create({
            data: {
              id: versionId,
              companyEntityId: companyId,
              versionNo: 1,
              name: `${name}-${suffix}`,
              unifiedSocialCreditCode: creditCode,
              isActive: true,
              action: "create"
            }
          });
          return { id: companyId, versionId, name: `${name}-${suffix}`, creditCode };
        };

        const gcCompany = await createCompany(
          "我方自营总包一公司",
          `91510000GC${suffix.toUpperCase()}01`
        );
        const coCompany = await createCompany(
          "我方协作参与二公司",
          `91510000CO${suffix.toUpperCase()}02`
        );

        const externalPartyId = randomUUID();
        const externalPartyVersionId = randomUUID();
        const externalPartyName = `外部施工总包企业-${suffix}`;
        const externalCreditCode = `91510000EX${suffix.toUpperCase()}99`;
        await ownerDb.businessParty.create({
          data: {
            id: externalPartyId,
            type: "organization",
            name: externalPartyName,
            normalizedName: externalPartyName,
            unifiedSocialCreditCode: externalCreditCode,
            status: "active",
            createdByUserId: chairman.id
          }
        });
        await ownerDb.businessPartyVersion.create({
          data: {
            id: externalPartyVersionId,
            businessPartyId: externalPartyId,
            versionNo: 1,
            snapshot: {
              name: externalPartyName,
              unifiedSocialCreditCode: externalCreditCode
            },
            createdByUserId: chairman.id
          }
        });

        const makeEvidenceFile = async (label: string) => {
          const id = randomUUID();
          const sha256 = createHash("sha256")
            .update(`pr1-e2e-${label}-${suffix}-${id}`)
            .digest("hex");
          await ownerDb.fileObject.create({
            data: {
              id,
              bucket: "private-local",
              objectKey: `pr1-e2e/${id}.pdf`,
              originalName: `${label}.pdf`,
              mimeType: "application/pdf",
              sizeBytes: 256,
              contentSha256: sha256,
              uploadedByUserId: projectFinance.id
            }
          });
          return { fileId: id, sha256 };
        };
        const selfReserveFile = await makeEvidenceFile("self-reserve");
        const selfDisputeFile = await makeEvidenceFile("self-dispute");
        const extReserveFile = await makeEvidenceFile("ext-reserve");
        const extDisputeFile = await makeEvidenceFile("ext-dispute");
        const dummyFile = await makeEvidenceFile("dummy-bad");

        const selfProject = await ownerDb.project.create({
          data: {
            id: randomUUID(),
            code: `SELF-${suffix.toUpperCase()}`,
            name: `水务局自营总包项目-${suffix}`,
            isActive: true
          }
        });
        const extProject = await ownerDb.project.create({
          data: {
            id: randomUUID(),
            code: `EXT-${suffix.toUpperCase()}`,
            name: `外部施工企业总包项目-${suffix}`,
            isActive: true
          }
        });

        for (const projectId of [selfProject.id, extProject.id]) {
          await ownerDb.projectMember.createMany({
            data: [
              {
                id: randomUUID(),
                projectId,
                userId: projectFinance.id,
                positionKey: "finance_staff"
              },
              {
                id: randomUUID(),
                projectId,
                userId: projectFinance.id,
                positionKey: "finance_director"
              },
              {
                id: randomUUID(),
                projectId,
                userId: projectContract.id,
                positionKey: "contract_staff"
              },
              {
                id: randomUUID(),
                projectId,
                userId: projectContract.id,
                positionKey: "contract_director"
              }
            ]
          });
        }

        // ============================================================
        // 场景 A：空白项目 -> 绑定我方自营总包 -> getProfile & 自动开账
        // ============================================================
        const beforeProfile = await requestJson(
          chairman.token,
          "GET",
          `/projects/${selfProject.id}/operating-profile`
        );
        expect(beforeProfile.status).toBe(200);
        expect(beforeProfile.body).toMatchObject({
          projectId: selfProject.id,
          contractingMode: "unconfigured",
          constructionEnterprise: null,
          generalContractorCompany: null,
          operatingLedgerEffectiveDate: null,
          participatingCompanies: []
        });

        const bindSelfRes = await requestJson(
          chairman.token,
          "POST",
          `/projects/${selfProject.id}/self-operated-general-contractor`,
          {
            companyEntityId: gcCompany.id,
            effectiveFrom: "2026-08-01",
            changeReason: "我方公司直接承接总包，无外部施工企业"
          }
        );
        expect(bindSelfRes.status).toBe(201);

        // 确认未向外部往来单位表 BusinessParty 写入影子记录，锚点落库正确
        const pollutedParty = await ownerDb.businessParty.findUnique({
          where: { id: gcCompany.id }
        });
        expect(pollutedParty).toBeNull();

        const anchorRows = await ownerDb.projectAffiliateAssignment.findMany({
          where: { projectId: selfProject.id }
        });
        expect(anchorRows).toHaveLength(1);
        expect(anchorRows[0]).toMatchObject({
          projectId: selfProject.id,
          assignmentKind: "self_operated_anchor",
          projectContractingMode: "self_operated",
          sourceCompanyEntityId: gcCompany.id,
          sourceCompanyEntityVersionId: gcCompany.versionId,
          businessPartyId: gcCompany.id,
          businessPartyVersionId: gcCompany.versionId,
          endedAt: null
        });
        const selfAnchorId = anchorRows[0].id;

        // getProfile 返回 contractingMode='self_operated' & constructionEnterprise=null & generalContractorCompany & 一步自动开账
        const afterProfile = await requestJson<{
          projectId: string;
          contractingMode: string;
          operatingLedgerEffectiveDate: string | null;
          constructionEnterprise: unknown;
          generalContractorCompany: {
            companyEntityId: string;
            companyEntityVersionId: string;
            name: string;
            creditCode: string | null;
            effectiveFrom: string;
            isLocked: boolean;
          } | null;
          participatingCompanies: Array<{
            id: string;
            companyEntityId: string;
            status: string;
          }>;
        }>(
          chairman.token,
          "GET",
          `/projects/${selfProject.id}/operating-profile`
        );
        expect(afterProfile.status).toBe(200);
        expect(afterProfile.body.contractingMode).toBe("self_operated");
        expect(afterProfile.body.constructionEnterprise).toBeNull();
        expect(afterProfile.body.operatingLedgerEffectiveDate).toBe(
          "2026-08-01"
        );
        expect(afterProfile.body.generalContractorCompany).toMatchObject({
          companyEntityId: gcCompany.id,
          companyEntityVersionId: gcCompany.versionId,
          name: gcCompany.name,
          creditCode: gcCompany.creditCode,
          effectiveFrom: "2026-08-01",
          isLocked: true
        });
        expect(afterProfile.body.participatingCompanies).toHaveLength(1);
        expect(afterProfile.body.participatingCompanies[0]).toMatchObject({
          companyEntityId: gcCompany.id,
          status: "active"
        });
        const gcParticipantId = afterProfile.body.participatingCompanies[0].id;

        // 不可重复绑定自营总包，也不可再绑定外部施工企业
        const rebindSelf = await requestJson(
          chairman.token,
          "POST",
          `/projects/${selfProject.id}/self-operated-general-contractor`,
          {
            companyEntityId: coCompany.id,
            effectiveFrom: "2026-08-01",
            changeReason: "尝试重复绑定"
          }
        );
        expect(rebindSelf.status).toBe(400);

        const bindExternalOnSelf = await requestJson(
          chairman.token,
          "POST",
          `/projects/${selfProject.id}/construction-enterprise`,
          {
            businessPartyVersionId: externalPartyVersionId,
            effectiveFrom: "2026-08-01T00:00:00.000Z",
            changeReason: "尝试在自营项目绑定外部施工企业"
          }
        );
        expect(bindExternalOnSelf.status).toBe(400);

        // ============================================================
        // 场景 B：参与公司保护（自营总包禁删禁停，协作公司可正常增删）
        // ============================================================
        const removeGcRes = await requestJson(
          chairman.token,
          "DELETE",
          `/projects/${selfProject.id}/participating-companies/${gcParticipantId}`
        );
        expect(removeGcRes.status).toBe(400);
        expect(readMessage(removeGcRes.body)).toContain("自营总包公司");

        const deactivateGcRes = await requestJson(
          chairman.token,
          "PATCH",
          `/projects/${selfProject.id}/participating-companies/${gcParticipantId}/deactivation`,
          {
            endedOn: "2026-08-15",
            changeReason: "尝试停用总包公司"
          }
        );
        expect(deactivateGcRes.status).toBe(400);
        expect(readMessage(deactivateGcRes.body)).toContain("自营总包公司");

        const addCoRes = await requestJson<{ id: string }>(
          chairman.token,
          "POST",
          `/projects/${selfProject.id}/participating-companies`,
          {
            companyEntityId: coCompany.id,
            effectiveFrom: "2026-08-02",
            changeReason: "协作公司共同参与"
          }
        );
        expect(addCoRes.status).toBe(201);
        const delCoRes = await requestJson(
          chairman.token,
          "DELETE",
          `/projects/${selfProject.id}/participating-companies/${addCoRes.body.id}`
        );
        expect(delCoRes.status).toBe(200);

        // ============================================================
        // 场景 C：necessary-expense-reserve 不传 affiliateAssignmentId 成功，
        //        且 construction_enterprise 持有人硬拦截
        // ============================================================
        const selfReserveRes = await requestJson<{
          reserveId: string;
          entryId: string;
        }>(
          projectFinance.token,
          "POST",
          "/necessary-expense-reserves/drafts",
          {
            projectId: selfProject.id,
            businessCode: `NER-SELF-${suffix.toUpperCase()}`,
            fundHolderKind: "participating_company",
            fundHolderId: gcCompany.id,
            reasonKind: "mandatory_closeout",
            title: "自营项目法定竣工收尾准备金",
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: selfReserveFile.sha256,
            basisSummary: "自营总包项目收尾资料准备依据",
            entryKind: "establish",
            amountCents: "150000",
            occurredAt: "2026-08-10",
            evidenceLevel: "A",
            evidenceFileId: selfReserveFile.fileId,
            evidenceSha256: selfReserveFile.sha256,
            reason: "自营项目无挂靠参数建立准备金",
            idempotencyKey: randomUUID()
          }
        );
        expect(selfReserveRes.status).toBe(201);
        expect(selfReserveRes.body.reserveId).toBeTruthy();

        const reserveRow =
          await ownerDb.projectNecessaryExpenseReserve.findUniqueOrThrow({
            where: { id: selfReserveRes.body.reserveId }
          });
        expect(reserveRow.affiliateAssignmentId).toBe(selfAnchorId);

        const illegalReserveRes = await requestJson(
          projectFinance.token,
          "POST",
          "/necessary-expense-reserves/drafts",
          {
            projectId: selfProject.id,
            businessCode: `NER-SELF-BAD-${suffix.toUpperCase()}`,
            fundHolderKind: "construction_enterprise",
            fundHolderId: externalPartyVersionId,
            reasonKind: "mandatory_closeout",
            title: "非法施工企业持有人",
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: dummyFile.sha256,
            basisSummary: "非法测试",
            entryKind: "establish",
            amountCents: "100000",
            occurredAt: "2026-08-10",
            evidenceLevel: "A",
            evidenceFileId: dummyFile.fileId,
            evidenceSha256: dummyFile.sha256,
            reason: "非法测试",
            idempotencyKey: randomUUID()
          }
        );
        expect(illegalReserveRes.status).toBe(400);
        expect(readMessage(illegalReserveRes.body)).toContain(
          "自营总包项目无外部施工企业"
        );

        // ============================================================
        // 场景 D：project-fund-dispute 不传 affiliateAssignmentId 成功，
        //        且 construction_enterprise 与 inter_subject 硬拦截
        // ============================================================
        const selfDisputeRes = await requestJson<{
          disputeId: string;
          entryId: string;
        }>(
          projectFinance.token,
          "POST",
          "/project-fund-disputes/drafts",
          {
            projectId: selfProject.id,
            businessCode: `PFD-SELF-${suffix.toUpperCase()}`,
            fundHolderKind: "participating_company",
            fundHolderId: gcCompany.id,
            disputeKind: "downstream",
            counterpartyKind: "downstream_counterparty",
            counterpartyId: `sub-${suffix}`,
            counterpartyNameSnapshot: "下游分包单位甲",
            referenceCode: `SUB-REF-${suffix.toUpperCase()}`,
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: selfDisputeFile.sha256,
            entryKind: "establish",
            amountCents: "180000",
            occurredAt: "2026-08-10",
            evidenceLevel: "A",
            evidenceFileId: selfDisputeFile.fileId,
            evidenceSha256: selfDisputeFile.sha256,
            disputeSummary: "自营项目下游结算争议",
            idempotencyKey: randomUUID()
          }
        );
        expect(selfDisputeRes.status).toBe(201);
        expect(selfDisputeRes.body.disputeId).toBeTruthy();

        const disputeRow = await ownerDb.projectFundDispute.findUniqueOrThrow({
          where: { id: selfDisputeRes.body.disputeId }
        });
        expect(disputeRow.affiliateAssignmentId).toBe(selfAnchorId);

        const illegalDisputeHolder = await requestJson(
          projectFinance.token,
          "POST",
          "/project-fund-disputes/drafts",
          {
            projectId: selfProject.id,
            businessCode: `PFD-SELF-BAD1-${suffix.toUpperCase()}`,
            fundHolderKind: "construction_enterprise",
            fundHolderId: externalPartyVersionId,
            disputeKind: "downstream",
            counterpartyKind: "downstream_counterparty",
            counterpartyId: `sub-${suffix}`,
            counterpartyNameSnapshot: "下游分包单位甲",
            referenceCode: `SUB-REF2-${suffix.toUpperCase()}`,
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: dummyFile.sha256,
            entryKind: "establish",
            amountCents: "180000",
            occurredAt: "2026-08-10",
            evidenceLevel: "A",
            evidenceFileId: dummyFile.fileId,
            evidenceSha256: dummyFile.sha256,
            disputeSummary: "非法施工企业持有人",
            idempotencyKey: randomUUID()
          }
        );
        expect(illegalDisputeHolder.status).toBe(400);
        expect(readMessage(illegalDisputeHolder.body)).toContain(
          "自营总包项目无外部施工企业"
        );

        const illegalDisputeInterSubject = await requestJson(
          projectFinance.token,
          "POST",
          "/project-fund-disputes/drafts",
          {
            projectId: selfProject.id,
            businessCode: `PFD-SELF-BAD2-${suffix.toUpperCase()}`,
            fundHolderKind: "participating_company",
            fundHolderId: gcCompany.id,
            disputeKind: "inter_subject",
            counterpartyKind: "participating_company",
            counterpartyId: gcCompany.id,
            counterpartyNameSnapshot: gcCompany.name,
            referenceCode: `SUB-REF3-${suffix.toUpperCase()}`,
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: dummyFile.sha256,
            entryKind: "establish",
            amountCents: "180000",
            occurredAt: "2026-08-10",
            evidenceLevel: "A",
            evidenceFileId: dummyFile.fileId,
            evidenceSha256: dummyFile.sha256,
            disputeSummary: "非法主体归属争议",
            idempotencyKey: randomUUID()
          }
        );
        expect(illegalDisputeInterSubject.status).toBe(400);
        expect(readMessage(illegalDisputeInterSubject.body)).toContain(
          "不支持施工企业与参与公司资金归属争议"
        );

        // ============================================================
        // 场景 E：表外 outside / 对上 upward 合同与清分 clearing 硬拦截
        // ============================================================
        const outsideContractRes = await requestJson(
          projectContract.token,
          "POST",
          "/contracts",
          {
            projectId: selfProject.id,
            contractTypeKey: "material_purchase",
            numericProtocolVersion: 2,
            relationship: "outside"
          }
        );
        expect(outsideContractRes.status).toBe(400);
        expect(readMessage(outsideContractRes.body)).toContain("自营总包");

        const upwardContractRes = await requestJson(
          projectContract.token,
          "POST",
          "/contracts",
          {
            projectId: selfProject.id,
            contractTypeKey: "labor_subcontract",
            numericProtocolVersion: 2,
            relationship: "upward"
          }
        );
        expect(upwardContractRes.status).toBe(400);
        expect(readMessage(upwardContractRes.body)).toContain("自营总包");

        const clearingRes = await requestJson(
          projectFinance.token,
          "POST",
          "/clearing-cases",
          {
            projectId: selfProject.id,
            constructionEnterpriseAssignmentId: selfAnchorId,
            category: "management_fee",
            governedSubjectKey: `self-clearing-${suffix}`,
            authoritativeGrossCapCents: "10000",
            idempotencyKey: randomUUID(),
            expectedRevision: 0
          }
        );
        expect(clearingRes.status).toBe(400);
        expect(readMessage(clearingRes.body)).toContain(
          "自营总包项目无外部施工企业，不支持施工企业扣款对账与清分"
        );

        // ============================================================
        // 场景 F：已有外部施工企业项目零回归
        // ============================================================
        const bindExtRes = await requestJson<{ id: string }>(
          chairman.token,
          "POST",
          `/projects/${extProject.id}/construction-enterprise`,
          {
            businessPartyVersionId: externalPartyVersionId,
            effectiveFrom: "2026-08-01T00:00:00.000Z",
            changeReason: "外部施工企业总包首次绑定"
          }
        );
        expect(bindExtRes.status).toBe(201);
        const extAssignmentId = bindExtRes.body.id;

        const addExtParticipantRes = await requestJson(
          chairman.token,
          "POST",
          `/projects/${extProject.id}/participating-companies`,
          {
            companyEntityId: coCompany.id,
            effectiveFrom: "2026-08-01",
            changeReason: "外部模式我方参与公司加入"
          }
        );
        expect(addExtParticipantRes.status).toBe(201);

        const extProfileRes = await requestJson<{
          contractingMode: string;
          operatingLedgerEffectiveDate: string | null;
          generalContractorCompany: unknown;
          constructionEnterprise: {
            assignmentId: string;
            businessPartyVersionId: string;
            name: string;
          } | null;
        }>(
          chairman.token,
          "GET",
          `/projects/${extProject.id}/operating-profile`
        );
        expect(extProfileRes.status).toBe(200);
        expect(extProfileRes.body).toMatchObject({
          contractingMode: "external_construction_enterprise",
          operatingLedgerEffectiveDate: "2026-08-01",
          generalContractorCompany: null,
          constructionEnterprise: {
            assignmentId: extAssignmentId,
            businessPartyVersionId: externalPartyVersionId,
            name: externalPartyName
          }
        });

        // 外部模式不可切换为自营
        const switchExtToSelf = await requestJson(
          chairman.token,
          "POST",
          `/projects/${extProject.id}/self-operated-general-contractor`,
          {
            companyEntityId: gcCompany.id,
            effectiveFrom: "2026-08-01",
            changeReason: "尝试在外部项目切换自营"
          }
        );
        expect(switchExtToSelf.status).toBe(400);

        // 外部模式不传 affiliateAssignmentId 仍被拒绝，传了且使用 construction_enterprise 持有人正常通过
        const extReserveMissingAssignment = await requestJson(
          projectFinance.token,
          "POST",
          "/necessary-expense-reserves/drafts",
          {
            projectId: extProject.id,
            businessCode: `NER-EXT-MISS-${suffix.toUpperCase()}`,
            fundHolderKind: "construction_enterprise",
            fundHolderId: externalPartyVersionId,
            reasonKind: "mandatory_closeout",
            title: "外部模式缺挂靠标识应失败",
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: dummyFile.sha256,
            basisSummary: "外部模式校验",
            entryKind: "establish",
            amountCents: "120000",
            occurredAt: "2026-08-10",
            evidenceLevel: "A",
            evidenceFileId: dummyFile.fileId,
            evidenceSha256: dummyFile.sha256,
            reason: "外部模式缺少挂靠分配标识",
            idempotencyKey: randomUUID()
          }
        );
        expect(extReserveMissingAssignment.status).toBe(400);

        const extReserveOk = await requestJson<{ reserveId: string }>(
          projectFinance.token,
          "POST",
          "/necessary-expense-reserves/drafts",
          {
            projectId: extProject.id,
            businessCode: `NER-EXT-OK-${suffix.toUpperCase()}`,
            affiliateAssignmentId: extAssignmentId,
            fundHolderKind: "construction_enterprise",
            fundHolderId: externalPartyVersionId,
            reasonKind: "mandatory_closeout",
            title: "外部项目必要费用准备回归",
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: extReserveFile.sha256,
            basisSummary: "外部模式回归验证",
            entryKind: "establish",
            amountCents: "120000",
            occurredAt: "2026-08-10",
            evidenceLevel: "A",
            evidenceFileId: extReserveFile.fileId,
            evidenceSha256: extReserveFile.sha256,
            reason: "外部项目回归通过",
            idempotencyKey: randomUUID()
          }
        );
        expect(extReserveOk.status).toBe(201);
        expect(extReserveOk.body.reserveId).toBeTruthy();

        const extDisputeOk = await requestJson<{ disputeId: string }>(
          projectFinance.token,
          "POST",
          "/project-fund-disputes/drafts",
          {
            projectId: extProject.id,
            businessCode: `PFD-EXT-OK-${suffix.toUpperCase()}`,
            affiliateAssignmentId: extAssignmentId,
            fundHolderKind: "construction_enterprise",
            fundHolderId: externalPartyVersionId,
            disputeKind: "downstream",
            counterpartyKind: "downstream_counterparty",
            counterpartyId: `ext-sub-${suffix}`,
            counterpartyNameSnapshot: "外部模式分包单位",
            referenceCode: `EXT-REF-${suffix.toUpperCase()}`,
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: extDisputeFile.sha256,
            entryKind: "establish",
            amountCents: "160000",
            occurredAt: "2026-08-10",
            evidenceLevel: "A",
            evidenceFileId: extDisputeFile.fileId,
            evidenceSha256: extDisputeFile.sha256,
            disputeSummary: "外部模式争议资金回归验证",
            idempotencyKey: randomUUID()
          }
        );
        expect(extDisputeOk.status).toBe(201);
        expect(extDisputeOk.body.disputeId).toBeTruthy();
      } finally {
        await app.close();
        await ownerDb.$disconnect();
      }
    });
  }
);
