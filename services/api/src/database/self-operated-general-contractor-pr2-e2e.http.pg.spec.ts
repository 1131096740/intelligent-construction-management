import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import * as ExcelJS from "exceljs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { JwtTokenService } from "../auth/jwt-token.service";
import { FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS } from "../fund-account/fund-account-ledger-excel";
import { ProjectFundingAvailabilityService } from "../project-funding/project-funding-availability.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const LIVE_PG16_ENABLED = process.env.SELF_OPERATED_PR2_E2E_PG16_RUN === "1";

export function assertDisposableSelfOperatedPr2DatabaseUrl(
  value: string | undefined
): string {
  if (!value || process.env.NODE_ENV === "production") {
    throw new Error(
      "PR 2 自营总包 E2E 测试必须连接非生产本机 PostgreSQL 16 测试库"
    );
  }
  const url = new URL(value);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  ) {
    throw new Error("PR 2 自营总包 E2E 测试拒绝非本机数据库目标");
  }
  return url.toString();
}

describe("self-operated general contractor PR 2 E2E target guard", () => {
  it("rejects production or non-local database URLs", () => {
    expect(() =>
      assertDisposableSelfOperatedPr2DatabaseUrl(
        "postgresql://user:pass@example.com/prod"
      )
    ).toThrow("PR 2 自营总包 E2E 测试拒绝非本机数据库目标");
    expect(() =>
      assertDisposableSelfOperatedPr2DatabaseUrl(undefined)
    ).toThrow("PR 2 自营总包 E2E 测试必须连接非生产本机 PostgreSQL 16 测试库");
  });
});

interface HttpJsonResponse<T = Record<string, unknown>> {
  status: number;
  body: T;
}

function ledgerHeaderIndex(header: string): number {
  const idx = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.findIndex(
    (col) => col.header === header
  );
  if (idx < 0) throw new Error(`Missing ledger column: ${header}`);
  return idx + 1;
}

const describePg16 = LIVE_PG16_ENABLED ? describe : describe.skip;

describePg16(
  "PR 2 自营总包业主直收资金联动、业主主合同、OPS-09 更正红冲与结项归集真实 PG16 (jiangkong_runtime) 端到端闭环验收",
  () => {
    jest.setTimeout(180_000);

    it("贯通自营总包绑定、业主主合同、业主直接预付款资金联动与Excel导出、正负业主结算核抵、OPS-09更正/红冲/跨correction拦截、核对日前历史收款折叠、多我方公司结项持资归集及外部入口硬拦截", async () => {
      assertDisposableSelfOperatedPr2DatabaseUrl(process.env.DATABASE_URL);
      const ownerUrl = assertDisposableSelfOperatedPr2DatabaseUrl(
        process.env.SELF_OPERATED_PR2_E2E_OWNER_URL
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
        const isMultipart = payload instanceof FormData;
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          signal: AbortSignal.timeout(30_000),
          headers: {
            Authorization: `Bearer ${token}`,
            ...(payload !== undefined && !isMultipart
              ? { "Content-Type": "application/json" }
              : {})
          },
          ...(payload !== undefined
            ? { body: isMultipart ? payload : JSON.stringify(payload) }
            : {})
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

      const expectStatus = <T = Record<string, unknown>>(
        label: string,
        res: HttpJsonResponse<T>,
        expected: number
      ): T => {
        if (res.status !== expected) {
          throw new Error(
            `[${label}] expected HTTP ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`
          );
        }
        return res.body;
      };

      const readMessage = (body: Record<string, unknown>): string => {
        const msg = body.message;
        if (Array.isArray(msg)) return msg.join("；");
        return typeof msg === "string" ? msg : JSON.stringify(body);
      };

      try {
        const runtimePrisma = app.get(PrismaService);
        const jwtTokens = app.get(JwtTokenService);
        const fundingAvailability = app.get(ProjectFundingAvailabilityService);

        // 0. 确认运行时连接身份为严格非超管 jiangkong_runtime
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

        // 种子基础岗位、真实角色账号、两家我方公司（云南署舜 & 协作二公司）、凭证与空白项目
        const suffix = randomBytes(3).toString("hex");
        const password = `SelfOpPr2!${suffix}`;
        const passwordHash = await hash(password, 10);

        const ensurePosition = (key: string, name: string) =>
          ownerDb.position.upsert({
            where: { key },
            update: {},
            create: { key, name }
          });

        const posMap = {
          chairman: await ensurePosition("chairman", "董事长"),
          project_manager: await ensurePosition("project_manager", "项目经理"),
          contract_staff: await ensurePosition("contract_staff", "合同员"),
          contract_director: await ensurePosition(
            "contract_director",
            "合同主管"
          ),
          finance_staff: await ensurePosition("finance_staff", "出纳"),
          finance_director: await ensurePosition(
            "finance_director",
            "财务主管"
          ),
          finance_accountant: await ensurePosition(
            "finance_accountant",
            "会计"
          ),
          comprehensive_director: await ensurePosition(
            "comprehensive_director",
            "综合部主管"
          )
        };

        let phoneSeq = 9200001;
        const makeActor = async (
          name: string,
          roles: Array<keyof typeof posMap>
        ) => {
          const id = randomUUID();
          phoneSeq += 1;
          const phone = `138${String(phoneSeq).padStart(8, "0")}`;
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
          for (const key of roles) {
            await ownerDb.userPosition.create({
              data: {
                id: randomUUID(),
                userId: id,
                positionId: posMap[key].id,
                projectId: null
              }
            });
          }
          const token = jwtTokens.signAccessToken({
            id,
            phone,
            name: `${name}-${suffix}`
          });
          return { id, name: `${name}-${suffix}`, token };
        };

        const chairman = await makeActor("董事长PR2", ["chairman"]);
        const projectManager = await makeActor("项目经理PR2", [
          "project_manager"
        ]);
        const contractStaff = await makeActor("合同员PR2", ["contract_staff"]);
        const contractDirector = await makeActor("合同主管PR2", [
          "contract_director"
        ]);
        const financeStaff = await makeActor("出纳PR2", ["finance_staff"]);
        const financeDirector = await makeActor("财务主管PR2", [
          "finance_director"
        ]);
        const financeAccountant = await makeActor("会计PR2", [
          "finance_accountant"
        ]);
        const compDirector = await makeActor("综合部主管PR2", [
          "comprehensive_director"
        ]);

        // 上传出纳与财务主管手写签名（真实 HTTP 接口）
        for (const signer of [financeStaff, financeDirector]) {
          const sigForm = new FormData();
          sigForm.append(
            "file",
            new Blob([ONE_PIXEL_PNG], { type: "image/png" }),
            "sig.png"
          );
          const sigRes = await requestJson(
            signer.token,
            "POST",
            "/me/signature/canvas",
            sigForm
          );
          expectStatus(`sig-${signer.name}`, sigRes, 201);
        }

        const createCompany = async (name: string, creditCode: string) => {
          const companyId = randomUUID();
          const versionId = randomUUID();
          await ownerDb.companyEntity.create({
            data: {
              id: companyId,
              name: `${name}-${suffix}`,
              unifiedSocialCreditCode: creditCode,
              registeredAddress: "昆明市盘龙区",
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
              registeredAddress: "昆明市盘龙区",
              isActive: true,
              action: "create",
              actorUserId: chairman.id,
              actorRoleKey: "chairman"
            }
          });
          return {
            id: companyId,
            versionId,
            name: `${name}-${suffix}`,
            creditCode
          };
        };

        const gcCompany = await createCompany(
          "云南署舜建设工程有限公司",
          `91530100YN${suffix.toUpperCase()}01`
        );
        const coCompany = await createCompany(
          "云南署舜协作工程有限公司",
          `91530100CO${suffix.toUpperCase()}02`
        );

        const selfProject = await ownerDb.project.create({
          data: {
            id: randomUUID(),
            code: `YNSS-${suffix.toUpperCase()}`,
            name: `昆明市水务局自营总包项目-${suffix}`,
            isActive: true
          }
        });

        await ownerDb.projectMember.createMany({
          data: [
            {
              id: randomUUID(),
              projectId: selfProject.id,
              userId: projectManager.id,
              positionKey: "project_manager"
            },
            {
              id: randomUUID(),
              projectId: selfProject.id,
              userId: contractStaff.id,
              positionKey: "contract_staff"
            },
            {
              id: randomUUID(),
              projectId: selfProject.id,
              userId: contractDirector.id,
              positionKey: "contract_director"
            },
            {
              id: randomUUID(),
              projectId: selfProject.id,
              userId: financeStaff.id,
              positionKey: "finance_staff"
            },
            {
              id: randomUUID(),
              projectId: selfProject.id,
              userId: financeDirector.id,
              positionKey: "finance_director"
            },
            {
              id: randomUUID(),
              projectId: selfProject.id,
              userId: financeAccountant.id,
              positionKey: "finance_accountant"
            },
            {
              id: randomUUID(),
              projectId: selfProject.id,
              userId: compDirector.id,
              positionKey: "comprehensive_director"
            }
          ]
        });

        const makeFile = async (uploadedByUserId: string, label: string) => {
          const id = randomUUID();
          const sha256 = createHash("sha256")
            .update(`pr2-e2e-${label}-${suffix}-${id}`)
            .digest("hex");
          await ownerDb.fileObject.create({
            data: {
              id,
              bucket: "private-local",
              objectKey: `pr2-e2e/${id}.pdf`,
              originalName: `${label}.pdf`,
              mimeType: "application/pdf",
              sizeBytes: 512,
              contentSha256: sha256,
              uploadedByUserId,
              storageStatus: "active"
            }
          });
          return { id, sha256 };
        };

        const ownerName = `昆明市水务局-${suffix}`;

        // =====================================================================
        // 1. 空白项目 → 绑定自营总包公司（云南署舜）→ 自动加参与公司 + 自动开账
        // =====================================================================
        expectStatus(
          "bind-self-operated-gc",
          await requestJson(
            chairman.token,
            "POST",
            `/projects/${selfProject.id}/self-operated-general-contractor`,
            {
              companyEntityId: gcCompany.id,
              effectiveFrom: "2026-08-01",
              changeReason: "云南署舜自营总包直接承接水务局工程"
            }
          ),
          201
        );

        const profile = expectStatus<{
          contractingMode: string;
          operatingLedgerEffectiveDate: string | null;
          constructionEnterprise: unknown;
          generalContractorCompany: {
            companyEntityId: string;
            companyEntityVersionId: string;
            name: string;
            creditCode: string | null;
          } | null;
          participatingCompanies: Array<{
            id: string;
            companyEntityId: string;
            status: string;
          }>;
        }>(
          "get-operating-profile",
          await requestJson(
            chairman.token,
            "GET",
            `/projects/${selfProject.id}/operating-profile`
          ),
          200
        );
        expect(profile.contractingMode).toBe("self_operated");
        expect(profile.constructionEnterprise).toBeNull();
        expect(profile.operatingLedgerEffectiveDate).toBe("2026-08-01");
        expect(profile.generalContractorCompany).toMatchObject({
          companyEntityId: gcCompany.id,
          companyEntityVersionId: gcCompany.versionId,
          name: gcCompany.name,
          creditCode: gcCompany.creditCode
        });
        expect(profile.participatingCompanies).toHaveLength(1);
        expect(profile.participatingCompanies[0]).toMatchObject({
          companyEntityId: gcCompany.id,
          status: "active"
        });
        const gcParticipantId = profile.participatingCompanies[0]!.id;

        // =====================================================================
        // 2. 登记并确认业主主合同（校验 generalContractor* 写入、affiliate* 全空、
        //    contractorPartyName / contractorPartyKind 准确）
        // =====================================================================
        const ownerContractFile = await makeFile(
          contractStaff.id,
          "owner-main-contract"
        );
        const createdOwnerContract = expectStatus<{
          id: string;
          status: string;
          contractorPartyKind: string;
          contractorPartyName: string | null;
          generalContractorCompanyEntityId: string | null;
          generalContractorCompanyEntityVersionId: string | null;
          generalContractorNameSnapshot: string | null;
          generalContractorCreditCodeSnapshot: string | null;
          affiliateAssignmentId: string | null;
          affiliateBusinessPartyVersionId: string | null;
          affiliateNameSnapshot: string | null;
          affiliateCreditCodeSnapshot: string | null;
        }>(
          "record-owner-contract",
          await requestJson(
            contractStaff.token,
            "POST",
            `/projects/${selfProject.id}/owner-contracts`,
            {
              ownerName,
              contractName: `水务局管网改造施工总承包合同-${suffix}`,
              contractCode: `YZ-SELF-${suffix.toUpperCase()}`,
              signedAt: "2026-08-02T00:00:00.000Z",
              amountNature: "fixed",
              amountCents: "50000000",
              taxRateBps: 900,
              pricingMethod: "固定综合单价",
              paymentTermsSummary: "预付20%，按月进度款支付80%",
              retentionSummary: "竣工结算审定价3%质保金",
              fileId: ownerContractFile.id
            }
          ),
          201
        );
        expect(createdOwnerContract.status).toBe("pending_confirm");
        expect(createdOwnerContract.contractorPartyKind).toBe(
          "self_operated_company"
        );
        expect(createdOwnerContract.contractorPartyName).toBe(gcCompany.name);
        expect(createdOwnerContract.generalContractorCompanyEntityId).toBe(
          gcCompany.id
        );
        expect(createdOwnerContract.affiliateAssignmentId).toBeNull();
        expect(createdOwnerContract.affiliateBusinessPartyVersionId).toBeNull();
        expect(createdOwnerContract.affiliateNameSnapshot).toBeNull();
        expect(createdOwnerContract.affiliateCreditCodeSnapshot).toBeNull();

        const confirmedOwnerContract = expectStatus<{ status: string }>(
          "confirm-owner-contract",
          await requestJson(
            contractDirector.token,
            "POST",
            `/projects/${selfProject.id}/owner-contracts/${createdOwnerContract.id}/confirmation`,
            { confirmationPassword: password }
          ),
          201
        );
        expect(confirmedOwnerContract.status).toBe("effective");

        const ownerContractDb =
          await ownerDb.projectOwnerContract.findUniqueOrThrow({
            where: { id: createdOwnerContract.id }
          });
        expect(ownerContractDb.generalContractorCompanyEntityId).toBe(
          gcCompany.id
        );
        expect(ownerContractDb.generalContractorCompanyEntityVersionId).toBe(
          gcCompany.versionId
        );
        expect(ownerContractDb.generalContractorNameSnapshot).toBe(
          gcCompany.name
        );
        expect(ownerContractDb.generalContractorCreditCodeSnapshot).toBe(
          gcCompany.creditCode
        );
        expect(ownerContractDb.affiliateAssignmentId).toBeNull();
        expect(ownerContractDb.affiliateBusinessPartyVersionId).toBeNull();
        expect(ownerContractDb.affiliateNameSnapshot).toBeNull();
        expect(ownerContractDb.affiliateCreditCodeSnapshot).toBeNull();

        const ownerContractList = expectStatus<{
          contractingMode: string;
          constructionEnterprise: unknown;
          generalContractorCompany: {
            companyEntityId: string;
            name: string;
          } | null;
          contracts: Array<{
            id: string;
            status: string;
            contractorPartyKind: string;
            contractorPartyName: string | null;
            affiliateAssignmentId: string | null;
            generalContractorCompanyEntityId: string | null;
          }>;
        }>(
          "list-owner-contracts",
          await requestJson(
            contractDirector.token,
            "GET",
            `/projects/${selfProject.id}/owner-contracts`
          ),
          200
        );
        expect(ownerContractList.contractingMode).toBe("self_operated");
        expect(ownerContractList.constructionEnterprise).toBeNull();
        expect(ownerContractList.generalContractorCompany).toMatchObject({
          companyEntityId: gcCompany.id,
          name: gcCompany.name
        });
        expect(ownerContractList.contracts).toHaveLength(1);
        expect(ownerContractList.contracts[0]).toMatchObject({
          id: createdOwnerContract.id,
          status: "effective",
          contractorPartyKind: "self_operated_company",
          contractorPartyName: gcCompany.name,
          affiliateAssignmentId: null,
          generalContractorCompanyEntityId: gcCompany.id
        });

        // =====================================================================
        // 3. 结算前先登记业主直接预付款（owner_payment_to_company, post_opening_add,
        //    出纳密码确认一步生效）→ 全链路校验
        // =====================================================================
        const advanceVoucher = await makeFile(
          financeStaff.id,
          "owner-advance-receipt"
        );

        // 期初未开户时必须 409 FUND_ACCOUNT_OPENING_REQUIRED
        const missingOpeningRes = await requestJson<{ code?: string }>(
          financeStaff.token,
          "POST",
          `/projects/${selfProject.id}/owner-payments`,
          {
            ownerName,
            paidAt: "2026-08-15",
            amountYuan: "20000.00",
            periodLabel: "开工预付款",
            remark: "水务局首笔预付款",
            voucherFileId: advanceVoucher.id,
            evidenceReference: "建行回单-YZ-001",
            confirmationPassword: password,
            idempotencyKey: randomUUID()
          }
        );
        expect(missingOpeningRes.status).toBe(409);
        expect(missingOpeningRes.body.code).toBe(
          "FUND_ACCOUNT_OPENING_REQUIRED"
        );

        // 为云南署舜对公户登记期初（asOfDate = 2026-08-10, 余额 50000.00）
        const openGcAccount = expectStatus<{ accountId?: string }>(
          "open-gc-fund-account",
          await requestJson(
            financeStaff.token,
            "POST",
            "/fund-accounts/openings",
            {
              scopeKey: `company:${gcCompany.id}`,
              balanceYuan: "50000",
              asOfDate: "2026-08-10",
              evidenceReference: "云南署舜2026-08-10期初银行对账单",
              reconciliationNote: "云南署舜期初余额核对",
              reason: "PR2 自营总包测试期初",
              idempotencyKey: randomUUID(),
              sources: [
                {
                  amountYuan: "50000",
                  sourceStatus: "known",
                  sourceName: "云南署舜自有资金",
                  projectStatus: "company_daily"
                }
              ]
            }
          ),
          201
        );
        const gcAccountId =
          openGcAccount.accountId ??
          (
            await ownerDb.registeredFundAccount.findUniqueOrThrow({
              where: { scopeKey: `company:${gcCompany.id}` }
            })
          ).id;

        // 会计只读不能登记业主直付
        const acctPayBlocked = await requestJson(
          financeAccountant.token,
          "POST",
          `/projects/${selfProject.id}/owner-payments`,
          {
            ownerName,
            paidAt: "2026-08-15",
            amountYuan: "20000.00",
            voucherFileId: advanceVoucher.id,
            evidenceReference: "会计越权测试",
            confirmationPassword: password,
            idempotencyKey: randomUUID()
          }
        );
        expect(acctPayBlocked.status).toBe(403);

        // 出纳密码确认一步登记业主直接预付款 20000.00（2026-08-15 > 2026-08-10 → post_opening_add）
        const advancePayment = expectStatus<{
          id: string;
          status: string;
          amountYuan: string;
          ownerName: string;
          paidAt: string;
        }>(
          "record-owner-direct-advance",
          await requestJson(
            financeStaff.token,
            "POST",
            `/projects/${selfProject.id}/owner-payments`,
            {
              ownerName,
              paidAt: "2026-08-15",
              amountYuan: "20000.00",
              periodLabel: "开工预付款",
              remark: "水务局直接预付款到云南署舜对公户",
              voucherFileId: advanceVoucher.id,
              evidenceReference: "建行回单-YZ-20260815-01",
              confirmationPassword: password,
              idempotencyKey: randomUUID()
            }
          ),
          201
        );
        expect(advancePayment).toMatchObject({
          status: "confirmed",
          amountYuan: "20000.0000",
          ownerName,
          paidAt: "2026-08-15"
        });

        // 校验 DB ProjectUpstreamFundFact + FundAccountBalanceRegistration + FundAccountSourceBatch
        const advanceFactDb =
          await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
            where: { id: advancePayment.id }
          });
        expect(advanceFactDb).toMatchObject({
          projectId: selfProject.id,
          factType: "owner_payment_to_company",
          entryKind: "original",
          effectDirection: "increase",
          amountCents: 2_000_000n,
          companyEntityId: gcCompany.id,
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-08-10",
          fundAccountId: gcAccountId,
          status: "confirmed"
        });
        expect(advanceFactDb.fundRegistrationId).toBeTruthy();
        expect(advanceFactDb.fundSourceBatchId).toBeTruthy();

        const advanceRegDb =
          await ownerDb.fundAccountBalanceRegistration.findUniqueOrThrow({
            where: { id: advanceFactDb.fundRegistrationId! },
            include: { sources: true }
          });
        expect(advanceRegDb.kind).toBe("owner_direct_receipt");
        expect(advanceRegDb.balanceYuan?.toFixed(4)).toBe("70000.0000"); // 50000 + 20000
        const advanceSourceBatch = advanceRegDb.sources.find(
          (s) => s.id === advanceFactDb.fundSourceBatchId
        );
        expect(advanceSourceBatch).toMatchObject({
          sourceStatus: "known",
          sourceName: `业主工程款 · ${ownerName}`,
          projectStatus: "project",
          projectId: selfProject.id
        });
        expect(advanceSourceBatch?.amountYuan.toFixed(4)).toBe("20000.0000");

        // 校验 FundAccountLedger JSON 显示「业主直接工程款到账」
        const gcAccPayload = expectStatus<{
          scopeKey: string;
          balanceYuan: string | null;
          ledgerEntries: Array<{
            id: string;
            businessKind: string;
            businessKindLabel: string;
            changeYuan: string | null;
            includedInOpening: boolean;
            affectsBalance: boolean;
          }>;
        }>(
          "read-gc-fund-account",
          await requestJson(
            financeDirector.token,
            "GET",
            `/fund-accounts/company:${gcCompany.id}`
          ),
          200
        );
        expect(gcAccPayload.balanceYuan).toBe("70000.0000");
        const directLedgerEntry = gcAccPayload.ledgerEntries.find(
          (e) => e.businessKind === "owner_direct_receipt"
        );
        expect(directLedgerEntry).toBeDefined();
        expect(directLedgerEntry).toMatchObject({
          businessKind: "owner_direct_receipt",
          businessKindLabel: "业主直接工程款到账",
          changeYuan: "+20000.0000",
          includedInOpening: false,
          affectsBalance: true
        });

        // 校验 Excel 导出真实 .xlsx 包含「业主直接工程款到账」与 +20000.00
        const excelRes = await fetch(
          `${baseUrl}/fund-account-ledger/export.xlsx?scopeKey=${encodeURIComponent(`company:${gcCompany.id}`)}`,
          {
            headers: { Authorization: `Bearer ${financeDirector.token}` },
            signal: AbortSignal.timeout(30_000)
          }
        );
        expect(excelRes.status).toBe(200);
        const excelBuf = Buffer.from(await excelRes.arrayBuffer());
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(excelBuf as unknown as ExcelJS.Buffer);
        const sheet = workbook.getWorksheet("资金业务明细账");
        expect(sheet).toBeDefined();
        let foundOwnerDirectExcelRow = false;
        const kindCol = ledgerHeaderIndex("业务类型");
        const changeCol = ledgerHeaderIndex("本次变动金额（元）");
        const origAmountCol = ledgerHeaderIndex("原单金额（元）");
        const treatmentCol = ledgerHeaderIndex("口径（实时动余额 / 已含期初）");
        sheet!.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          if (row.getCell(kindCol).value === "业主直接工程款到账") {
            foundOwnerDirectExcelRow = true;
            expect(Number(row.getCell(changeCol).value)).toBeCloseTo(20000, 2);
          }
        });
        expect(foundOwnerDirectExcelRow).toBe(true);

        // 校验项目自有资金池已增加 20000.00（2,000,000 分）
        const poolAfterAdvance = await runtimePrisma.$transaction((tx) =>
          fundingAvailability.assertPersistedProjectFundingLedgerCoverage(
            tx,
            selfProject.id
          )
        );
        expect(poolAfterAdvance.projectCashSourceAmountCents).toBe(2_000_000n);

        // 校验 operating-funds-overview 返回精确 ownerBalance.advanceYuan = 20000.0000
        const overviewAfterAdvance = expectStatus<{
          contractingMode: string;
          constructionEnterprise: unknown;
          generalContractorCompany: {
            companyEntityId: string;
            name: string;
          } | null;
          ownerBalance: {
            settlementYuan: string;
            receivedYuan: string;
            outstandingYuan: string;
            advanceYuan: string;
          } | null;
        }>(
          "overview-after-advance",
          await requestJson(
            financeDirector.token,
            "GET",
            `/projects/${selfProject.id}/operating-funds-overview`
          ),
          200
        );
        expect(overviewAfterAdvance.contractingMode).toBe("self_operated");
        expect(overviewAfterAdvance.constructionEnterprise).toBeNull();
        expect(overviewAfterAdvance.generalContractorCompany).toMatchObject({
          companyEntityId: gcCompany.id,
          name: gcCompany.name
        });
        expect(overviewAfterAdvance.ownerBalance).toEqual({
          settlementYuan: "0.0000",
          receivedYuan: "20000.0000",
          outstandingYuan: "0.0000",
          advanceYuan: "20000.0000"
        });

        // 校验 OperatingImpactEntry 绝无 construction_enterprise_funds_* 且 receivable_decrease 方向正确
        const advanceImpacts = await ownerDb.operatingImpactEntry.findMany({
          where: { projectId: selfProject.id },
          orderBy: { createdAt: "asc" }
        });
        expect(
          advanceImpacts.some((i) =>
            i.impactKind.startsWith("construction_enterprise_funds_")
          )
        ).toBe(false);
        expect(
          advanceImpacts.find(
            (i) => i.impactKind === "company_project_funds_increase"
          )
        ).toMatchObject({
          direction: "increase",
          amountCents: 2_000_000n,
          subjectKind: "participating_company",
          subjectId: gcCompany.id
        });
        expect(
          advanceImpacts.find((i) => i.impactKind === "receivable_decrease")
        ).toMatchObject({
          direction: "decrease",
          amountCents: 2_000_000n,
          subjectKind: "participating_company",
          subjectId: gcCompany.id
        });

        // =====================================================================
        // 4. 登记业主正数结算 + 负数冲减结算 → 校验业主余额与未结算预付款自动核抵
        // =====================================================================
        const posSettlementFile = await makeFile(
          contractDirector.id,
          "owner-settlement-pos"
        );
        expectStatus(
          "record-owner-settlement-positive",
          await requestJson(
            contractDirector.token,
            "POST",
            `/projects/${selfProject.id}/owner-settlements`,
            {
              ownerName,
              settledAt: "2026-08-18",
              amountYuan: "35000.0000",
              periodLabel: "第一期进度结算",
              remark: "水务局第一期审核结算",
              voucherFileId: posSettlementFile.id,
              confirmationPassword: password,
              idempotencyKey: randomUUID()
            }
          ),
          201
        );

        const overviewAfterPosSettle = expectStatus<{
          ownerBalance: {
            settlementYuan: string;
            receivedYuan: string;
            outstandingYuan: string;
            advanceYuan: string;
          } | null;
        }>(
          "overview-after-pos-settlement",
          await requestJson(
            financeDirector.token,
            "GET",
            `/projects/${selfProject.id}/operating-funds-overview`
          ),
          200
        );
        // 35000 结算 - 20000 预付款 = 15000 应收，预付款自动核抵归 0
        expect(overviewAfterPosSettle.ownerBalance).toEqual({
          settlementYuan: "35000.0000",
          receivedYuan: "20000.0000",
          outstandingYuan: "15000.0000",
          advanceYuan: "0.0000"
        });

        // 负数冲减结算 -20000.0000 → 累计结算 15000.0000 < 已收 20000.0000 → 形成未结算预付款 5000.0000
        const negSettlementFile = await makeFile(
          contractDirector.id,
          "owner-settlement-neg"
        );
        expectStatus(
          "record-owner-settlement-negative",
          await requestJson(
            contractDirector.token,
            "POST",
            `/projects/${selfProject.id}/owner-settlements`,
            {
              ownerName,
              settledAt: "2026-08-19",
              amountYuan: "-20000.0000",
              periodLabel: "第一期核减调整",
              remark: "审计核减工程量",
              voucherFileId: negSettlementFile.id,
              confirmationPassword: password,
              idempotencyKey: randomUUID()
            }
          ),
          201
        );

        const overviewAfterNegSettle = expectStatus<{
          ownerBalance: {
            settlementYuan: string;
            receivedYuan: string;
            outstandingYuan: string;
            advanceYuan: string;
          } | null;
        }>(
          "overview-after-neg-settlement",
          await requestJson(
            financeDirector.token,
            "GET",
            `/projects/${selfProject.id}/operating-funds-overview`
          ),
          200
        );
        expect(overviewAfterNegSettle.ownerBalance).toEqual({
          settlementYuan: "15000.0000",
          receivedYuan: "20000.0000",
          outstandingYuan: "0.0000",
          advanceYuan: "5000.0000"
        });

        const ownerSpOverview = expectStatus<{
          summary: {
            ownerSettledTotalYuan: string;
            ownerPaidTotalYuan: string;
            ownerReceivableYuan: string;
          };
        }>(
          "owner-settlement-payments-overview",
          await requestJson(
            financeDirector.token,
            "GET",
            `/projects/${selfProject.id}/owner-settlement-payments`
          ),
          200
        );
        expect(ownerSpOverview.summary).toMatchObject({
          ownerSettledTotalYuan: "15000.0000",
          ownerPaidTotalYuan: "20000.0000",
          ownerReceivableYuan: "-5000.0000"
        });

        // =====================================================================
        // 5. 财务主管执行 OPS-09 更正与红冲（含净调减校验）+ 跨 correction 拦截
        //    + 核对日前 included_in_opening 历史收款（不动余额、明细账折叠且不污染期间小计）
        // =====================================================================
        // 5a. 同公司 OPS-09 更正净调增: 20000 -> 25000 (+5000)
        const corrUpReq = expectStatus<{
          originalFactId: string;
          replacementFactId: string;
          crossedCorrection: boolean;
        }>(
          "ops09-owner-direct-up-request",
          await requestJson(
            financeStaff.token,
            "POST",
            `/projects/${selfProject.id}/construction-payment-corrections`,
            {
              sourceType: "owner_payment_to_company",
              originalFactId: advancePayment.id,
              correctionReason: "核对银行回单补正金额至25000元",
              idempotencyKey: randomUUID(),
              amountCents: "2500000"
            }
          ),
          201
        );
        expect(corrUpReq.crossedCorrection).toBe(false);

        // 出纳无权确认 OPS-09 更正
        expect(
          (
            await requestJson(
              financeStaff.token,
              "POST",
              `/projects/${selfProject.id}/construction-payment-corrections/owner_payment_to_company/${advancePayment.id}/confirmation`,
              {
                confirmationPassword: password,
                confirmationActionId: randomUUID()
              }
            )
          ).status
        ).toBe(403);

        // 财务主管确认净调增
        expectStatus(
          "ops09-owner-direct-up-confirm",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/construction-payment-corrections/owner_payment_to_company/${advancePayment.id}/confirmation`,
            {
              confirmationPassword: password,
              confirmationActionId: randomUUID()
            }
          ),
          201
        );
        const regAfterUp =
          await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
            where: { accountId: gcAccountId, status: "confirmed" },
            orderBy: { version: "desc" }
          });
        expect(regAfterUp.kind).toBe("owner_direct_correction");
        expect(regAfterUp.balanceYuan?.toFixed(4)).toBe("75000.0000"); // 70000 + 5000

        // 5b. 链式 OPS-09 更正净调减: 25000 -> 18000 (-7000，针对根事实 ID 防重复扣减)
        const corrDownReq = expectStatus<{
          originalFactId: string;
          replacementFactId: string;
        }>(
          "ops09-owner-direct-down-request",
          await requestJson(
            financeStaff.token,
            "POST",
            `/projects/${selfProject.id}/construction-payment-corrections`,
            {
              sourceType: "owner_payment_to_company",
              originalFactId: advancePayment.id,
              correctionReason: "二次核对银行流水净调减至18000元",
              idempotencyKey: randomUUID(),
              amountCents: "1800000"
            }
          ),
          201
        );
        expect(corrDownReq.originalFactId).toBe(corrUpReq.replacementFactId);

        expectStatus(
          "ops09-owner-direct-down-confirm",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/construction-payment-corrections/owner_payment_to_company/${advancePayment.id}/confirmation`,
            {
              confirmationPassword: password,
              confirmationActionId: randomUUID()
            }
          ),
          201
        );
        const regAfterDown =
          await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
            where: { accountId: gcAccountId, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: { orderBy: { lineNo: "asc" } } }
          });
        expect(regAfterDown.kind).toBe("owner_direct_correction");
        expect(regAfterDown.balanceYuan?.toFixed(4)).toBe("68000.0000"); // 75000 - 7000

        const poolAfterDown = await runtimePrisma.$transaction((tx) =>
          fundingAvailability.assertPersistedProjectFundingLedgerCoverage(
            tx,
            selfProject.id
          )
        );
        expect(poolAfterDown.projectCashSourceAmountCents).toBe(1_800_000n);

        // 5c. 单独红冲：先记一笔 6000.00，再由财务主管整笔红冲回退 6000.00
        const secondPayVoucher = await makeFile(
          financeStaff.id,
          "owner-direct-second"
        );
        const secondPay = expectStatus<{ id: string }>(
          "record-second-owner-direct",
          await requestJson(
            financeStaff.token,
            "POST",
            `/projects/${selfProject.id}/owner-payments`,
            {
              ownerName,
              paidAt: "2026-08-20",
              amountYuan: "6000.00",
              periodLabel: "误录待红冲款",
              voucherFileId: secondPayVoucher.id,
              evidenceReference: "建行回单-YZ-20260820-ERR",
              confirmationPassword: password,
              idempotencyKey: randomUUID()
            }
          ),
          201
        );
        const regBeforeStandaloneRev =
          await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
            where: { accountId: gcAccountId, status: "confirmed" },
            orderBy: { version: "desc" }
          });
        expect(regBeforeStandaloneRev.balanceYuan?.toFixed(4)).toBe(
          "74000.0000"
        );

        // 出纳无权单独红冲
        expect(
          (
            await requestJson(
              financeStaff.token,
              "POST",
              `/projects/${selfProject.id}/upstream-fund-facts`,
              {
                factType: "owner_payment_to_company",
                entryKind: "reversal",
                adjustsFactId: secondPay.id,
                effectDirection: "decrease",
                occurredAt: "2026-08-20",
                amountCents: "600000",
                counterpartyName: ownerName,
                basisType: "written",
                companyEntityId: gcCompany.id,
                evidenceReference: "出纳越权红冲测试",
                confirmedReceipt: true,
                confirmationPassword: password,
                idempotencyKey: randomUUID()
              }
            )
          ).status
        ).toBe(403);

        // 财务主管执行整笔红冲
        const standaloneRev = expectStatus<{
          id: string;
          fundRegistrationId: string | null;
        }>(
          "standalone-reversal-owner-direct",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/upstream-fund-facts`,
            {
              factType: "owner_payment_to_company",
              entryKind: "reversal",
              adjustsFactId: secondPay.id,
              effectDirection: "decrease",
              occurredAt: "2026-08-20",
              amountCents: "600000",
              counterpartyName: ownerName,
              basisType: "written",
              companyEntityId: gcCompany.id,
              evidenceReference: "整笔红冲误录款 6000 元",
              confirmedReceipt: true,
              confirmationPassword: password,
              idempotencyKey: randomUUID()
            }
          ),
          201
        );
        expect(standaloneRev.fundRegistrationId).toBeTruthy();

        const regAfterStandaloneRev =
          await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
            where: { accountId: gcAccountId, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: { orderBy: { lineNo: "asc" } } }
          });
        expect(regAfterStandaloneRev.kind).toBe("owner_direct_reversal");
        expect(regAfterStandaloneRev.balanceYuan?.toFixed(4)).toBe("68000.0000");

        // 校验红冲 OperatingImpactEntry 方向：receivable_decrease 为 increase（恢复应收），绝无 construction_enterprise_funds_*
        const revFact = await ownerDb.operatingFact.findFirstOrThrow({
          where: {
            projectId: selfProject.id,
            sourceBusinessId: standaloneRev.id
          },
          include: { impacts: true }
        });
        expect(
          revFact.impacts.find((i) => i.impactKind === "receivable_decrease")
        ).toMatchObject({
          direction: "increase",
          amountCents: 600_000n
        });
        expect(
          revFact.impacts.find(
            (i) => i.impactKind === "company_project_funds_increase"
          )
        ).toMatchObject({
          direction: "decrease",
          amountCents: 600_000n
        });

        // 5d. 跨 correction 余额更正拦截验证
        const manualCorrReq = expectStatus<{
          id: string;
          approvalInstanceId: string;
        }>(
          "manual-fund-balance-correction-request",
          await requestJson(
            financeStaff.token,
            "POST",
            "/fund-accounts/corrections",
            {
              scopeKey: `company:${gcCompany.id}`,
              previousRegistrationId: regAfterStandaloneRev.id,
              balanceYuan: "69000",
              asOfDate: "2026-08-10",
              evidenceReference: "云南署舜盘点核对余额更正",
              reconciliationNote: "盘点调整 +1000 元",
              reason: "模拟跨余额核对更正拦截场景",
              idempotencyKey: randomUUID(),
              coveredExecutionIds: [],
              sources: regAfterStandaloneRev.sources.map((s) => ({
                previousSourceBatchId: s.id,
                amountYuan:
                  s.lineNo === 1
                    ? s.amountYuan.plus(1000).toFixed(4)
                    : s.amountYuan.toFixed(4),
                sourceStatus: s.sourceStatus,
                sourceName: s.sourceName,
                projectStatus: s.projectStatus,
                projectId: s.projectId
              }))
            }
          ),
          201
        );
        expectStatus(
          "manual-fund-balance-correction-confirm",
          await requestJson(
            financeDirector.token,
            "POST",
            `/fund-accounts/registrations/${manualCorrReq.id}/confirm`,
            {
              idempotencyKey: randomUUID(),
              expectedApprovalInstanceId: manualCorrReq.approvalInstanceId,
              reviewNote: "核实人工盘点余额 69000 元",
              confirmationPassword: password
            }
          ),
          201
        );

        // 发起跨 correction 的 OPS-09 更正 (18000 -> 19000)
        const crossCorrReq = expectStatus<{
          originalFactId: string;
          replacementFactId: string;
          crossedCorrection: boolean;
        }>(
          "cross-correction-owner-direct-request",
          await requestJson(
            financeStaff.token,
            "POST",
            `/projects/${selfProject.id}/construction-payment-corrections`,
            {
              sourceType: "owner_payment_to_company",
              originalFactId: corrDownReq.replacementFactId,
              correctionReason: "跨余额更正后调整项目收款台账至19000元",
              idempotencyKey: randomUUID(),
              amountCents: "1900000"
            }
          ),
          201
        );
        expect(crossCorrReq.crossedCorrection).toBe(true);

        // 不带显式跳过参数必须 409 CROSS_CORRECTION_CONFIRMATION_REQUIRED
        const crossBlocked = await requestJson<{ code?: string }>(
          financeDirector.token,
          "POST",
          `/projects/${selfProject.id}/construction-payment-corrections/owner_payment_to_company/${corrDownReq.replacementFactId}/confirmation`,
          {
            confirmationPassword: password,
            confirmationActionId: randomUUID()
          }
        );
        expect(crossBlocked.status).toBe(409);
        expect(crossBlocked.body.code).toBe(
          "CROSS_CORRECTION_CONFIRMATION_REQUIRED"
        );

        // 带显式 skipFundBalanceOnCrossCorrection + reason 后放行，且对公户余额保持 69000.0000 不动
        expectStatus(
          "cross-correction-owner-direct-confirm-with-skip",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/construction-payment-corrections/owner_payment_to_company/${corrDownReq.replacementFactId}/confirmation`,
            {
              confirmationPassword: password,
              confirmationActionId: randomUUID(),
              skipFundBalanceOnCrossCorrection: true,
              fundBalanceSkippedReason:
                "已核实69000元盘点余额含差额，仅修订项目业主收款台账"
            }
          ),
          201
        );
        const latestRegAfterCross =
          await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
            where: { accountId: gcAccountId, status: "confirmed" },
            orderBy: { version: "desc" }
          });
        expect(latestRegAfterCross.id).toBe(manualCorrReq.id);
        expect(latestRegAfterCross.balanceYuan?.toFixed(4)).toBe("69000.0000");

        // 5e. 核对日前 included_in_opening 历史收款（2026-08-05 < 2026-08-10）
        const histVoucherStaff = await makeFile(
          financeStaff.id,
          "owner-hist-staff"
        );
        // 出纳无权将收款归入期初
        expect(
          (
            await requestJson(
              financeStaff.token,
              "POST",
              `/projects/${selfProject.id}/owner-payments`,
              {
                ownerName,
                paidAt: "2026-08-05",
                amountYuan: "12000.00",
                voucherFileId: histVoucherStaff.id,
                evidenceReference: "出纳历史收款越权测试",
                fundOpeningTreatment: "included_in_opening",
                confirmationPassword: password,
                idempotencyKey: randomUUID()
              }
            )
          ).status
        ).toBe(403);

        const histVoucherDir = await makeFile(
          financeDirector.id,
          "owner-hist-director"
        );
        const histPayment = expectStatus<{ id: string; status: string }>(
          "record-owner-direct-historical-included",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/owner-payments`,
            {
              ownerName,
              paidAt: "2026-08-05",
              amountYuan: "12000.00",
              periodLabel: "期初前历史预收",
              remark: "期初余额已含该笔业主直付",
              voucherFileId: histVoucherDir.id,
              evidenceReference: "历史回单-YZ-20260805",
              fundOpeningTreatment: "included_in_opening",
              confirmationPassword: password,
              idempotencyKey: randomUUID()
            }
          ),
          201
        );
        const histFactDb =
          await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
            where: { id: histPayment.id }
          });
        expect(histFactDb).toMatchObject({
          factType: "owner_payment_to_company",
          fundOpeningTreatment: "included_in_opening",
          fundAccountId: gcAccountId,
          fundRegistrationId: null,
          fundSourceBatchId: null
        });

        // 不动对公户余额（仍为 69000.0000），明细账折叠显示且不污染期间流入小计
        const gcAccHistPayload = expectStatus<{
          scopeKey: string;
          balanceYuan: string | null;
          ledgerEntries: Array<{
            id: string;
            businessKind: string;
            businessKindLabel: string;
            changeYuan: string | null;
            originalAmountYuan: string | null;
            includedInOpening: boolean;
            affectsBalance: boolean;
          }>;
        }>(
          "read-gc-fund-account-after-hist",
          await requestJson(
            financeDirector.token,
            "GET",
            `/fund-accounts/company:${gcCompany.id}`
          ),
          200
        );
        expect(gcAccHistPayload.balanceYuan).toBe("69000.0000");
        const foldedHistEntry = gcAccHistPayload.ledgerEntries.find(
          (e) =>
            e.businessKind === "owner_direct_receipt" &&
            e.includedInOpening === true
        );
        expect(foldedHistEntry).toBeDefined();
        expect(foldedHistEntry).toMatchObject({
          businessKindLabel: "业主直接工程款到账",
          includedInOpening: true,
          affectsBalance: false,
          changeYuan: null,
          originalAmountYuan: "12000.0000"
        });

        // 核验 Excel 导出（含已含期初折叠项）中该笔原单金额 12000、本次变动金额为 0，且期间收入小计未将 12000 计入
        const excelRes2 = await fetch(
          `${baseUrl}/fund-account-ledger/export.xlsx?scopeKey=${encodeURIComponent(`company:${gcCompany.id}`)}&includeOpeningIncluded=true`,
          {
            headers: { Authorization: `Bearer ${financeDirector.token}` },
            signal: AbortSignal.timeout(30_000)
          }
        );
        expect(excelRes2.status).toBe(200);
        const wb2 = new ExcelJS.Workbook();
        await wb2.xlsx.load(
          Buffer.from(await excelRes2.arrayBuffer()) as unknown as ExcelJS.Buffer
        );
        const sheet2 = wb2.getWorksheet("资金业务明细账")!;
        let subtotalInflow: number | null = null;
        let sawFoldedHistInExcel = false;
        sheet2.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          const col1Text = String(row.getCell(1).value ?? "");
          const kindVal = String(row.getCell(kindCol).value ?? "");
          const treatmentVal = String(row.getCell(treatmentCol).value ?? "");
          if (col1Text.startsWith("期间收入小计")) {
            subtotalInflow = Number(row.getCell(changeCol).value);
          }
          if (
            kindVal === "业主直接工程款到账" &&
            treatmentVal.includes("已含期初")
          ) {
            sawFoldedHistInExcel = true;
            expect(Number(row.getCell(origAmountCol).value)).toBeCloseTo(
              12000,
              2
            );
            expect(Number(row.getCell(changeCol).value ?? 0)).toBeCloseTo(0, 2);
          }
        });
        expect(sawFoldedHistInExcel).toBe(true);
        // 期间收入小计仅汇总实时动余额业务：+20000(首笔) +5000(调增) +6000(第二笔) = 31000（不含盘点更正+1000，也绝不含12000历史折叠项！）
        expect(subtotalInflow).not.toBeNull();
        expect(subtotalInflow!).toBeCloseTo(31000, 2);

        // =====================================================================
        // 6. 多我方公司参与 + 项目结项临时分配与终分持资归集按 companyEntityId 准确
        //    + 外部施工企业专属收款/对上入口全部硬拦截
        // =====================================================================
        const coParticipant = expectStatus<{ id: string }>(
          "add-second-participating-company",
          await requestJson(
            chairman.token,
            "POST",
            `/projects/${selfProject.id}/participating-companies`,
            {
              companyEntityId: coCompany.id,
              effectiveFrom: "2026-08-02",
              changeReason: "云南署舜协作工程公司共同参与本项目"
            }
          ),
          201
        );

        // 读取项目结项工作台：绝不报 409！同时返回两家参与公司
        const closeWorkbench = expectStatus<{
          projection: { fingerprint: string } | null;
          participatingCompanies: Array<{
            id: string;
            companyEntityId: string;
            companyName: string;
          }>;
        }>(
          "get-close-profit-workbench",
          await requestJson(
            financeDirector.token,
            "GET",
            `/projects/${selfProject.id}/close-profit`
          ),
          200
        );
        expect(closeWorkbench.projection?.fingerprint).toBeTruthy();
        expect(closeWorkbench.participatingCompanies.map((c) => c.companyEntityId).sort()).toEqual(
          [gcCompany.id, coCompany.id].sort()
        );

        // 推进前置收口阶段 → 创建临时分配（验证 self_operated_anchor 路径无 409）→ 最终盈亏确认 → 终分提交并确认，验证持资归集按 companyEntityId 准确
        const closeBasisFile = await makeFile(
          financeDirector.id,
          "close-profit-basis"
        );
        const readFp = async () =>
          expectStatus<{ projection: { fingerprint: string } }>(
            "read-close-fp",
            await requestJson(
              financeDirector.token,
              "GET",
              `/projects/${selfProject.id}/close-profit`
            ),
            200
          ).projection.fingerprint;

        expectStatus(
          "close-stage-construction",
          await requestJson(
            projectManager.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/stages/construction_completed/complete`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              basis: {
                summary: "自营总包工程竣工验收合格",
                evidenceFileIds: [closeBasisFile.id]
              }
            }
          ),
          201
        );
        expectStatus(
          "close-stage-owner-settlement",
          await requestJson(
            contractDirector.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/stages/owner_settlement_completed/complete`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              basis: {
                summary: "业主结算全部确认完成",
                evidenceFileIds: [closeBasisFile.id]
              }
            }
          ),
          201
        );
        expectStatus(
          "close-attest-contract",
          await requestJson(
            contractDirector.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/downstream-cost/attestations/contract`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              basis: {
                summary: "合同下游成本确认无遗漏",
                evidenceFileIds: [closeBasisFile.id]
              }
            }
          ),
          201
        );
        expectStatus(
          "close-attest-finance",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/downstream-cost/attestations/finance`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              basis: {
                summary: "财务下游成本核对无遗漏",
                evidenceFileIds: [closeBasisFile.id]
              }
            }
          ),
          201
        );
        expectStatus(
          "close-stage-tax-clearing",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/stages/tax_and_enterprise_clearing_completed/complete`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              basis: {
                summary: "自营项目税费清算完毕（无外部施工企业清分）",
                evidenceFileIds: [closeBasisFile.id]
              }
            }
          ),
          201
        );

        // 登记临时分配（验证自营总包项目不报 409）
        const tempDist = expectStatus<{
          temporaryDistributionId: string;
          profitAuthorizationId: string;
        }>(
          "create-temporary-distribution",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/temporary-distributions`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              projectParticipatingCompanyId: coParticipant.id,
              amountCents: "300000", // 3000 元
              basis: {
                summary: "协作参与公司阶段性暂分",
                evidenceFileIds: [closeBasisFile.id]
              }
            }
          ),
          201
        );
        expect(tempDist.temporaryDistributionId).toBeTruthy();
        expect(tempDist.profitAuthorizationId).toBeTruthy();

        // 提交并确认最终盈亏（当前累计结算收入 15000 元 = 1,500,000 分，无下游成本，最终利润 = 1,500,000 分）
        const finalProfitSub = expectStatus<{ id: string }>(
          "submit-final-profit",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/final-profit/submissions`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              basis: {
                summary: "自营项目最终盈亏核算提交",
                evidenceFileIds: [closeBasisFile.id]
              }
            }
          ),
          201
        );
        expectStatus(
          "confirm-final-profit",
          await requestJson(
            chairman.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/final-profit/confirm`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              submissionId: finalProfitSub.id
            }
          ),
          201
        );

        // 提交并确认最终利润分配：云南署舜 1,000,000 分（10000 元），协作公司 500,000 分（5000 元）
        const distSub = expectStatus<{ id: string }>(
          "submit-distribution",
          await requestJson(
            financeDirector.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/distributions/submissions`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              basis: {
                summary: "两家参与公司按约定分配最终利润",
                evidenceFileIds: [closeBasisFile.id]
              },
              lines: [
                {
                  projectParticipatingCompanyId: gcParticipantId,
                  finalShareCents: "1000000"
                },
                {
                  projectParticipatingCompanyId: coParticipant.id,
                  finalShareCents: "500000"
                }
              ]
            }
          ),
          201
        );
        expectStatus(
          "confirm-distribution",
          await requestJson(
            chairman.token,
            "POST",
            `/projects/${selfProject.id}/close-profit/distributions/confirm`,
            {
              expectedProjectionFingerprint: await readFp(),
              idempotencyKey: randomUUID(),
              submissionId: distSub.id
            }
          ),
          201
        );

        // 验证 ProjectCloseDistributionLine 中持资归集严格按 companyEntityId 归属到云南署舜（19000 + 12000 = 31000 元 = 3,100,000 分），协作公司为 0
        const distLines = await ownerDb.projectCloseDistributionLine.findMany({
          where: { distribution: { projectId: selfProject.id } }
        });
        const gcDistLine = distLines.find(
          (l) => l.companyEntityId === gcCompany.id
        );
        const coDistLine = distLines.find(
          (l) => l.companyEntityId === coCompany.id
        );
        expect(gcDistLine).toBeDefined();
        expect(coDistLine).toBeDefined();
        expect(
          (gcDistLine!.sourceSnapshot as { currentCompanyProjectFundsCents?: string })
            .currentCompanyProjectFundsCents
        ).toBe("3100000");
        // 云南署舜已持有 31000 元项目资金 >= 其最终分配份额 10000 元，故 existingFundsAppliedCents = 1,000,000，无需再划款
        expect(gcDistLine!.existingFundsAppliedCents).toBe(1_000_000n);
        expect(gcDistLine!.toReceiveCents).toBe(0n);
        expect(
          (coDistLine!.sourceSnapshot as { currentCompanyProjectFundsCents?: string })
            .currentCompanyProjectFundsCents
        ).toBe("0");
        expect(coDistLine!.existingFundsAppliedCents).toBe(0n);
        expect(coDistLine!.toReceiveCents).toBe(500_000n);

        // 外部施工企业专属收款/对上入口在自营总包项目下全部硬拦截
        const badVoucher = await makeFile(financeDirector.id, "bad-external");
        const blockedOwnerToAffiliate = await requestJson(
          financeDirector.token,
          "POST",
          `/projects/${selfProject.id}/upstream-fund-facts`,
          {
            factType: "owner_payment_to_affiliate",
            entryKind: "original",
            effectDirection: "increase",
            occurredAt: "2026-08-21",
            amountCents: "10000",
            counterpartyName: ownerName,
            basisType: "written",
            evidenceFileId: badVoucher.id,
            confirmedReceipt: true,
            confirmationPassword: password,
            idempotencyKey: randomUUID()
          }
        );
        expectStatus("blocked-owner-to-affiliate", blockedOwnerToAffiliate, 400);
        expect(readMessage(blockedOwnerToAffiliate.body)).toContain("自营总包");

        // 施工企业向我方拨款：无真实表外结算直接 400 硬拦截，传伪造结算 ID 命中 403 防越权硬拦截；且无法创建对上施工企业合同
        const blockedAffiliateRemittanceNoLineage = await requestJson(
          financeDirector.token,
          "POST",
          `/projects/${selfProject.id}/upstream-fund-facts`,
          {
            factType: "affiliate_remittance_to_company",
            entryKind: "original",
            effectDirection: "increase",
            occurredAt: "2026-08-21",
            amountCents: "10000",
            counterpartyName: gcCompany.name,
            basisType: "written",
            companyEntityId: gcCompany.id,
            evidenceReference: "非法施工企业转款",
            confirmedReceipt: true,
            confirmationPassword: password,
            idempotencyKey: randomUUID()
          }
        );
        expectStatus(
          "blocked-affiliate-remittance-no-lineage",
          blockedAffiliateRemittanceNoLineage,
          400
        );

        const blockedAffiliateRemittanceFakeId = await requestJson(
          financeDirector.token,
          "POST",
          `/projects/${selfProject.id}/upstream-fund-facts`,
          {
            factType: "affiliate_remittance_to_company",
            entryKind: "original",
            effectDirection: "increase",
            occurredAt: "2026-08-21",
            amountCents: "10000",
            counterpartyName: gcCompany.name,
            basisType: "written",
            companyEntityId: gcCompany.id,
            affiliateCompanyContractId: randomUUID(),
            affiliateSettlementFactId: randomUUID(),
            invoiceRecordId: randomUUID(),
            evidenceReference: "非法施工企业转款伪造引用",
            confirmedReceipt: true,
            confirmationPassword: password,
            idempotencyKey: randomUUID()
          }
        );
        expectStatus(
          "blocked-affiliate-remittance-fake-id",
          blockedAffiliateRemittanceFakeId,
          403
        );

        const blockedAffiliateDeductionFact = await requestJson(
          financeDirector.token,
          "POST",
          `/projects/${selfProject.id}/upstream-fund-facts`,
          {
            factType: "affiliate_deduction",
            deductionCategory: "management_fee",
            entryKind: "original",
            effectDirection: "increase",
            occurredAt: "2026-08-21",
            amountCents: "10000",
            counterpartyName: gcCompany.name,
            basisType: "oral",
            idempotencyKey: randomUUID()
          }
        );
        expectStatus(
          "blocked-affiliate-deduction-fact",
          blockedAffiliateDeductionFact,
          400
        );
        expect(readMessage(blockedAffiliateDeductionFact.body)).toContain(
          "自营总包"
        );

        const blockedDeduction = await requestJson(
          compDirector.token,
          "POST",
          `/projects/${selfProject.id}/construction-enterprise-deductions`,
          {
            feeName: "非法施工企业扣费",
            amountCents: "1000",
            occurredAt: "2026-08-21",
            idempotencyKey: randomUUID()
          }
        );
        expectStatus("blocked-deduction", blockedDeduction, 400);
        expect(readMessage(blockedDeduction.body)).toContain("自营总包");

        const blockedAffiliateCorrection = await requestJson(
          financeDirector.token,
          "POST",
          `/projects/${selfProject.id}/construction-payment-corrections`,
          {
            sourceType: "affiliate_remittance_to_company",
            originalFactId: advancePayment.id,
            correctionReason: "非法外部更正入口",
            idempotencyKey: randomUUID(),
            amountCents: "10000"
          }
        );
        expectStatus(
          "blocked-affiliate-correction",
          blockedAffiliateCorrection,
          400
        );
        expect(readMessage(blockedAffiliateCorrection.body)).toContain(
          "自营总包"
        );

        const blockedUpwardContract = await requestJson(
          contractDirector.token,
          "POST",
          "/contracts",
          {
            projectId: selfProject.id,
            contractTypeKey: "labor_subcontract",
            numericProtocolVersion: 2,
            relationship: "upward"
          }
        );
        expectStatus("blocked-upward-contract", blockedUpwardContract, 400);
        expect(readMessage(blockedUpwardContract.body)).toContain("自营总包");

        // 全程最终校验：整个自营总包项目的 OperatingImpactEntry 绝无任何 construction_enterprise_funds_* 污染
        const allSelfImpacts = await ownerDb.operatingImpactEntry.findMany({
          where: { projectId: selfProject.id },
          select: { impactKind: true }
        });
        expect(allSelfImpacts.length).toBeGreaterThan(0);
        expect(
          allSelfImpacts.some((row) =>
            row.impactKind.startsWith("construction_enterprise_funds_")
          )
        ).toBe(false);
      } finally {
        await app.close();
        await ownerDb.$disconnect();
      }
    });
  }
);
