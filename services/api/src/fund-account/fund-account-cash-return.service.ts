import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import {
  businessAmountFromLegacyCents,
  chinaDateOnly,
  requiredPastChinaDate,
  sumBusinessAmounts,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import { normalizeUploadedOriginalName, type MemoryUploadedFile } from "../file/uploaded-file";
import { parseMoneyCentsInput } from "../money/decimal-money";
import { availableRegisteredBalance, RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  type ListProjectCashReturnsQueryDto,
  type ProjectCashReturnSourceKind,
  type RegisterProjectCashReturnDto,
  type ReverseProjectCashReturnDto
} from "./fund-account-cash-return.dto";
import { assertPublicCashCustodian } from "./public-cash-custodian";

type Tx = Prisma.TransactionClient;

const READ_ROLES: readonly RoleKey[] = [
  "comprehensive_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];

export const PROJECT_CASH_RETURN_SOURCE_KIND_LABELS: Readonly<Record<ProjectCashReturnSourceKind, string>> = {
  inside_contract: "表内合同",
  outside_contract: "表外合同",
  other: "其他"
};

function rejectedCashReturnWithoutWrite(message: string) {
  return new ConflictException({
    statusCode: 409,
    code: "PROJECT_CASH_RETURN_REJECTED_NO_WRITE",
    message
  });
}

function parseYuanToCents(raw: string, fieldLabel: string, allowZero = false): bigint {
  const text = raw?.trim();
  if (!text) throw new BadRequestException(`请填写${fieldLabel}`);
  if (!/^\d+(?:\.\d{1,2})?$/u.test(text)) {
    throw new BadRequestException(`${fieldLabel}请填写非负金额，最多保留两位小数`);
  }
  const [integerPart, fracPart = ""] = text.split(".");
  const cents = BigInt(integerPart) * 100n + BigInt(fracPart.padEnd(2, "0"));
  if (!allowZero && cents <= 0n) {
    throw new BadRequestException(`${fieldLabel}必须大于 0`);
  }
  return parseMoneyCentsInput(cents.toString(), fieldLabel, `${fieldLabel}格式不正确`);
}

function centsToYuanDecimal(cents: bigint): Prisma.Decimal {
  return new RegisteredBalanceDecimal(cents.toString()).div(100);
}

function centsToYuanText(cents: bigint): string {
  return businessAmountFromLegacyCents(cents) ?? "0.0000";
}

function buildSourceBatchLabel(sourceKind: ProjectCashReturnSourceKind, counterpartyName: string | null): string {
  const prefix = `项目现金回流·${PROJECT_CASH_RETURN_SOURCE_KIND_LABELS[sourceKind]}`;
  if (!counterpartyName) return prefix;
  const trimmed = counterpartyName.trim();
  if (!trimmed) return prefix;
  const combined = `${prefix}·${trimmed}`;
  return combined.length <= 120 ? combined : combined.slice(0, 120);
}

@Injectable()
export class FundAccountCashReturnService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly files?: FileService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  async options(actorId: string, projectId: string) {
    const normalizedProjectId = projectId.trim();
    if (!normalizedProjectId) throw new BadRequestException("请选择所属项目");
    return runReadOnlyTransaction(this.prisma, async tx => {
      await this.requireComprehensiveDirector(tx, actorId);
      const project = await tx.project.findFirst({
        where: { id: normalizedProjectId, isActive: true },
        select: { id: true, code: true, name: true }
      });
      if (!project) throw new BadRequestException("所选项目不可用，请重新选择");

      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        include: {
          publicCashCustody: { select: { currentCustodianId: true } },
          registrations: { orderBy: { version: "desc" }, take: 5 }
        }
      });
      const isCustodian = Boolean(account && account.publicCashCustody?.currentCustodianId === actorId);
      const needsCustodianSetup = Boolean(account && !account.publicCashCustody?.currentCustodianId);
      const latestConfirmed = account?.registrations.find(row => row.status === "confirmed") ?? null;
      const pendingReview = Boolean(account?.registrations.some(row => row.status === "pending_review"));

      const [contracts, outsideFacts, participating, activeCompanies] = await Promise.all([
        tx.contract.findMany({
          where: { projectId: project.id, voidedAt: null },
          select: {
            id: true,
            code: true,
            temporaryCode: true,
            name: true,
            counterparty: true,
            companyEntityId: true,
            companyEntityName: true
          },
          orderBy: { createdAt: "desc" },
          take: 200
        }),
        tx.projectAffiliateContractFact.findMany({
          where: { projectId: project.id, status: "confirmed", entryKind: "original" },
          select: {
            id: true,
            externalContractReference: true,
            counterpartyName: true,
            affiliateNameSnapshot: true
          },
          orderBy: { createdAt: "desc" },
          take: 200
        }),
        tx.projectParticipatingCompany.findMany({
          where: { projectId: project.id, endedAt: null },
          select: { companyEntityId: true, companyNameSnapshot: true },
          orderBy: { effectiveFrom: "asc" }
        }),
        tx.companyEntity.findMany({
          where: { isActive: true },
          select: { id: true, name: true },
          orderBy: { name: "asc" }
        })
      ]);

      const contractIds = contracts.map(contract => contract.id);
      const latestVersions = contractIds.length
        ? await tx.contractVersion.findMany({
            where: { contractId: { in: contractIds } },
            select: { contractId: true, versionNo: true, signingSubjectType: true },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : [];
      const signingTypeByContractId = new Map<string, string>();
      for (const version of latestVersions) {
        if (!signingTypeByContractId.has(version.contractId)) {
          signingTypeByContractId.set(version.contractId, version.signingSubjectType);
        }
      }
      const insideContracts = contracts
        .filter(contract => signingTypeByContractId.get(contract.id) !== "affiliate")
        .map(contract => ({
          id: contract.id,
          code: contract.code ?? contract.temporaryCode ?? "",
          name: contract.name,
          counterparty: contract.counterparty,
          companyEntityId: contract.companyEntityId,
          companyEntityName: contract.companyEntityName
        }));

      const participatingMap = new Map<string, string>();
      for (const row of participating) {
        participatingMap.set(row.companyEntityId, row.companyNameSnapshot);
      }
      const companies = participatingMap.size > 0
        ? [...participatingMap.entries()].map(([id, name]) => ({ id, name }))
        : activeCompanies;

      const canRegister = Boolean(account && isCustodian && latestConfirmed?.balanceYuan != null && !pendingReview);
      return {
        canRegister,
        project,
        publicCash: {
          accountId: account?.id ?? null,
          currentRegistrationId: latestConfirmed?.id ?? null,
          balanceYuan: latestConfirmed?.balanceYuan?.toFixed(4) ?? null,
          pendingReview,
          isCustodian,
          needsCustodianSetup,
          canRegister
        },
        insideContracts,
        outsideContracts: outsideFacts.map(fact => ({
          id: fact.id,
          code: fact.externalContractReference,
          counterpartyName: fact.counterpartyName,
          affiliateName: fact.affiliateNameSnapshot
        })),
        companies
      };
    });
  }

  async list(actorId: string, query: ListProjectCashReturnsQueryDto) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看项目现金回流记录");
      }

      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        include: {
          publicCashCustody: { select: { currentCustodianId: true } },
          registrations: {
            where: { status: "confirmed" },
            orderBy: { version: "desc" },
            take: 1,
            include: { sources: true }
          }
        }
      });
      const isCustodian = Boolean(
        roles.includes("comprehensive_director") &&
        account?.publicCashCustody?.currentCustodianId === actorId
      );
      const needsCustodianSetup = Boolean(
        roles.includes("comprehensive_director") &&
        account &&
        !account.publicCashCustody?.currentCustodianId
      );
      const currentConfirmed = account?.registrations[0] ?? null;
      const pendingReview = account
        ? (await tx.fundAccountBalanceRegistration.count({
            where: { accountId: account.id, status: "pending_review" }
          })) > 0
        : false;
      const available = currentConfirmed ? await availableRegisteredBalance(tx, currentConfirmed) : null;
      const lineageBatches = account
        ? await tx.fundAccountSourceBatch.findMany({
            where: { registration: { accountId: account.id } },
            select: { id: true, previousSourceBatchId: true }
          })
        : [];

      const includeReversed = query.includeReversed !== "false";
      const rows = await tx.projectCashReturnRegistration.findMany({
        where: {
          ...(query.projectId?.trim() ? { projectId: query.projectId.trim() } : {}),
          ...(includeReversed ? {} : { reversedAt: null })
        },
        include: {
          project: { select: { id: true, code: true, name: true } },
          evidenceFile: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
          createdBy: { select: { id: true, name: true } },
          reversedBy: { select: { id: true, name: true } }
        },
        orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }],
        take: 200
      });

      const childrenByParent = new Map<string, string[]>();
      for (const batch of lineageBatches) {
        if (!batch.previousSourceBatchId) continue;
        const list = childrenByParent.get(batch.previousSourceBatchId);
        if (list) list.push(batch.id);
        else childrenByParent.set(batch.previousSourceBatchId, [batch.id]);
      }
      const currentConfirmedSourceIds = new Set(
        currentConfirmed?.sources.map(source => source.id) ?? []
      );
      const descendantCache = new Map<string, string[]>();
      const descendantOf = (ancestorId: string): string[] => {
        if (!currentConfirmed) return [];
        const cached = descendantCache.get(ancestorId);
        if (cached) return cached;
        const reached = new Set<string>([ancestorId]);
        const queue: string[] = [ancestorId];
        for (let head = 0; head < queue.length; head += 1) {
          const children = childrenByParent.get(queue[head]!);
          if (!children) continue;
          for (const childId of children) {
            if (!reached.has(childId)) {
              reached.add(childId);
              queue.push(childId);
            }
          }
        }
        const matched = [...reached].filter(id => currentConfirmedSourceIds.has(id));
        descendantCache.set(ancestorId, matched);
        return matched;
      };

      return {
        publicCash: {
          currentRegistrationId: currentConfirmed?.id ?? null,
          balanceYuan: available?.balanceYuan?.toFixed(4) ?? null,
          pendingReview,
          needsCustodianSetup,
          canRegister: Boolean(isCustodian && currentConfirmed?.balanceYuan != null && !pendingReview)
        },
        items: rows.map(row => {
          const isOwnerCustodian = row.reversedAt === null && isCustodian && row.createdByUserId === actorId;
          let reversible = false;
          let reverseBlockedReason: string | null = null;
          if (row.reversedAt !== null) {
            reverseBlockedReason = "该笔记录已冲销";
          } else if (!isOwnerCustodian) {
            reverseBlockedReason = "仅原登记人且为当前在任综合部主管（公共现金保管人）可直接冲销";
          } else if (pendingReview || !currentConfirmed || !available || available.balanceYuan === null) {
            reverseBlockedReason = "公共现金账户存在待复核更正或余额未核对，暂不可冲销";
          } else {
            const descendants = descendantOf(row.sourceBatchId);
            const expectedYuan = centsToYuanDecimal(row.netCashReceivedCents);
            if (descendants.length !== 1) {
              reverseBlockedReason = "该笔回流现金来源批次已拆分或已核对调整，无法自动整笔冲销";
            } else {
              const targetSource = available.sources.find(source => source.id === descendants[0]);
              const currentSource = currentConfirmed.sources.find(source => source.id === descendants[0]);
              if (
                !targetSource ||
                !currentSource ||
                currentSource.amountYuan.lt(expectedYuan) ||
                targetSource.amountYuan.lt(expectedYuan) ||
                available.balanceYuan.lt(expectedYuan)
              ) {
                reverseBlockedReason = "该笔回流现金已有部分被实际付款或转款占用，当前剩余可用余额不足，不能直接整笔冲销";
              } else {
                reversible = true;
              }
            }
          }

          return {
            id: row.id,
            code: row.code,
            project: row.project,
            sourceKind: row.sourceKind as ProjectCashReturnSourceKind,
            sourceKindLabel: PROJECT_CASH_RETURN_SOURCE_KIND_LABELS[row.sourceKind as ProjectCashReturnSourceKind] ?? row.sourceKind,
            contractId: row.contractId,
            affiliateContractFactId: row.affiliateContractFactId,
            contractCodeSnapshot: row.contractCodeSnapshot,
            contractNameSnapshot: row.contractNameSnapshot,
            linkedCompanyEntityId: row.linkedCompanyEntityId,
            linkedCompanyNameSnapshot: row.linkedCompanyNameSnapshot,
            counterpartyName: row.counterpartyName,
            grossReturnedAmountCents: row.grossReturnedAmountCents.toString(),
            grossReturnedAmountYuan: centsToYuanText(row.grossReturnedAmountCents),
            handlingFeeAmountCents: row.handlingFeeAmountCents.toString(),
            handlingFeeAmountYuan: centsToYuanText(row.handlingFeeAmountCents),
            netCashReceivedCents: row.netCashReceivedCents.toString(),
            netCashReceivedYuan: centsToYuanText(row.netCashReceivedCents),
            receivedOn: row.receivedOn,
            reduceOriginalCost: row.reduceOriginalCost,
            evidenceReference: row.evidenceReference,
            evidenceFile: row.evidenceFile,
            note: row.note,
            createdByName: row.createdBy.name,
            createdAt: row.createdAt.toISOString(),
            status: row.reversedAt ? "reversed" as const : "active" as const,
            statusLabel: row.reversedAt ? "已冲销" : "已生效",
            reversedAt: row.reversedAt?.toISOString() ?? null,
            reversedByName: row.reversedBy?.name ?? null,
            reversalReason: row.reversalReason,
            canReverse: isOwnerCustodian,
            reversible,
            reverseBlockedReason
          };
        })
      };
    });
  }

  async uploadEvidenceFile(actorId: string, file: MemoryUploadedFile | undefined, idempotencyKey?: string) {
    if (!file) throw new BadRequestException("请选择要上传的现金回流凭证文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async tx => {
      await this.requireComprehensiveDirector(tx, actorId);
      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        select: { id: true }
      });
      if (!account) throw rejectedCashReturnWithoutWrite("公共现金账户尚未核对登记，不能上传回流凭证");
      await assertPublicCashCustodian(tx, account.id, actorId);
    });

    return this.files.uploadPrivateFile({
      originalName: normalizeUploadedOriginalName(file.originalname),
      mimeType: file.mimetype,
      sizeBytes: file.size,
      uploadedByUserId: actorId,
      buffer: file.buffer,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async register(actorId: string, input: RegisterProjectCashReturnDto) {
    const normalized = this.normalizeRegisterInput(input);
    const fingerprint = createHash("sha256").update(JSON.stringify({
      ...normalized,
      grossReturnedAmountCents: normalized.grossReturnedAmountCents.toString(),
      netCashReceivedCents: normalized.netCashReceivedCents.toString(),
      handlingFeeAmountCents: normalized.handlingFeeAmountCents.toString()
    })).digest("hex");

    const run = (onlyReplay: boolean) => this.prisma.$transaction(async tx => {
      await this.requireComprehensiveDirector(tx, actorId);
      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" }
      });

      const replay = await tx.projectCashReturnRegistration.findUnique({
        where: { idempotencyKey: normalized.idempotencyKey },
        include: { registration: { select: { balanceYuan: true } } }
      });
      if (replay) {
        if (replay.createdByUserId !== actorId || replay.accountId !== account?.id || replay.payloadFingerprint !== fingerprint) {
          throw new ConflictException("同一提交凭据不能用于不同的项目现金回流登记");
        }
        return this.mutationView(replay, replay.registration.balanceYuan!);
      }
      if (onlyReplay) throw new ConflictException("现金回流登记状态已变化，请保留原提交凭据核对");
      if (!account) {
        throw rejectedCashReturnWithoutWrite("公共现金账户余额待核对，请先登记或确认余额后再办理现金回流");
      }

      await tx.registeredFundAccount.update({
        where: { id: account.id },
        data: { writeRevision: { increment: 1 } }
      });
      await assertPublicCashCustodian(tx, account.id, actorId);

      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      const latest = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id },
        orderBy: { version: "desc" },
        select: { version: true, status: true }
      });
      if (latest?.status === "pending_review") {
        throw rejectedCashReturnWithoutWrite("请先完成公共现金账户的余额更正复核");
      }
      if (!current || current.balanceYuan === null) {
        throw rejectedCashReturnWithoutWrite("公共现金账户余额待核对，请先登记或确认余额后再办理现金回流");
      }
      if (current.id !== normalized.expectedRegistrationId) {
        throw rejectedCashReturnWithoutWrite("公共现金登记版本已变化，请刷新后重新核对");
      }

      const project = await tx.project.findFirst({
        where: { id: normalized.projectId, isActive: true },
        select: { id: true, code: true, name: true }
      });
      if (!project) throw new BadRequestException("所选所属项目不可用，请重新选择");

      const resolvedLink = await this.resolveSourceLink(tx, project.id, normalized);

      if (normalized.evidenceFileId) {
        if (this.files) {
          const lockedFile = await this.files.assertFileHasNoBusinessBinding(tx, normalized.evidenceFileId);
          if (lockedFile.uploadedByUserId !== actorId) {
            throw new ForbiddenException("现金回流凭证附件必须由当前登记人本人上传");
          }
        } else {
          const fileRow = await tx.fileObject.findUnique({
            where: { id: normalized.evidenceFileId },
            select: { id: true, uploadedByUserId: true, storageStatus: true }
          });
          if (!fileRow || fileRow.storageStatus !== "active") {
            throw new BadRequestException("所选凭证附件不存在或不可用");
          }
          if (fileRow.uploadedByUserId !== actorId) {
            throw new ForbiddenException("现金回流凭证附件必须由当前登记人本人上传");
          }
        }
        const alreadyBound = await tx.projectCashReturnRegistration.findUnique({
          where: { evidenceFileId: normalized.evidenceFileId },
          select: { id: true }
        });
        if (alreadyBound) {
          throw new ConflictException("该凭证附件已绑定其他项目现金回流记录");
        }
      }

      const netCashYuanText = centsToYuanText(normalized.netCashReceivedCents);
      let nextBalanceYuan: string;
      try {
        nextBalanceYuan = sumBusinessAmounts([current.balanceYuan.toFixed(4), netCashYuanText])!;
      } catch {
        throw rejectedCashReturnWithoutWrite("到账后登记余额超过可保存范围，请先核对账户");
      }

      const code = await this.nextCode(tx, normalized.receivedOn);
      const sourceName = buildSourceBatchLabel(normalized.sourceKind, resolvedLink.counterpartyName);
      const registration = await tx.fundAccountBalanceRegistration.create({
        data: {
          accountId: account.id,
          previousRegistrationId: current.id,
          version: latest!.version + 1,
          kind: "cash_return_receipt",
          status: "confirmed",
          balanceYuan: nextBalanceYuan,
          coveredExecutionIds: current.coveredExecutionIds,
          asOfDate: current.asOfDate,
          evidenceReference: normalized.evidenceReference,
          reconciliationNote: `项目现金回流登记（${code}，${PROJECT_CASH_RETURN_SOURCE_KIND_LABELS[normalized.sourceKind]}）`,
          reason: `项目现金回流到账（${code}）`,
          idempotencyKey: `cash-return:${normalized.idempotencyKey}`,
          payloadFingerprint: fingerprint,
          createdByUserId: actorId,
          confirmedByUserId: actorId,
          confirmedAt: new Date()
        }
      });

      const nextLineNo = Math.max(0, ...current.sources.map(source => source.lineNo)) + 1;
      const newSourceBatch = await tx.fundAccountSourceBatch.create({
        data: {
          registrationId: registration.id,
          lineNo: nextLineNo,
          amountYuan: netCashYuanText,
          sourceStatus: "known",
          sourceName,
          projectStatus: "project",
          projectId: project.id,
          previousSourceBatchId: null
        }
      });
      if (current.sources.length) {
        await tx.fundAccountSourceBatch.createMany({
          data: current.sources.map(source => ({
            registrationId: registration.id,
            lineNo: source.lineNo,
            previousSourceBatchId: source.id,
            amountYuan: source.amountYuan,
            sourceStatus: source.sourceStatus,
            sourceName: source.sourceName,
            projectStatus: source.projectStatus,
            projectId: source.projectId
          }))
        });
      }

      const record = await tx.projectCashReturnRegistration.create({
        data: {
          id: randomUUID(),
          code,
          projectId: project.id,
          accountId: account.id,
          registrationId: registration.id,
          sourceBatchId: newSourceBatch.id,
          sourceKind: normalized.sourceKind,
          contractId: resolvedLink.contractId,
          affiliateContractFactId: resolvedLink.affiliateContractFactId,
          linkedCompanyEntityId: resolvedLink.linkedCompanyEntityId,
          linkedCompanyNameSnapshot: resolvedLink.linkedCompanyNameSnapshot,
          contractCodeSnapshot: resolvedLink.contractCodeSnapshot,
          contractNameSnapshot: resolvedLink.contractNameSnapshot,
          counterpartyName: resolvedLink.counterpartyName,
          grossReturnedAmountCents: normalized.grossReturnedAmountCents,
          handlingFeeAmountCents: normalized.handlingFeeAmountCents,
          netCashReceivedCents: normalized.netCashReceivedCents,
          receivedOn: normalized.receivedOn,
          reduceOriginalCost: normalized.reduceOriginalCost,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          custodianUserId: actorId,
          createdByUserId: actorId,
          idempotencyKey: normalized.idempotencyKey,
          payloadFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.register",
        businessType: "project_cash_return",
        businessId: record.id,
        metadata: {
          code: record.code,
          projectId: record.projectId,
          accountId: account.id,
          sourceKind: record.sourceKind,
          contractId: record.contractId,
          affiliateContractFactId: record.affiliateContractFactId,
          linkedCompanyEntityId: record.linkedCompanyEntityId,
          grossReturnedAmountCents: record.grossReturnedAmountCents.toString(),
          handlingFeeAmountCents: record.handlingFeeAmountCents.toString(),
          netCashReceivedCents: record.netCashReceivedCents.toString(),
          receivedOn: record.receivedOn,
          reduceOriginalCost: record.reduceOriginalCost,
          evidenceFileId: record.evidenceFileId
        }
      });

      await tx.$executeRaw`
        SET CONSTRAINTS public."FundAccountBalanceRegistration_cash_return_receipt",
          public."ProjectCashReturnRegistration_receipt_check" IMMEDIATE
      `;

      return this.mutationView(record, registration.balanceYuan!);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    try {
      return await run(false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
        return run(true);
      }
      throw error;
    }
  }

  async reverse(actorId: string, cashReturnId: string, input: ReverseProjectCashReturnDto) {
    const id = cashReturnId.trim();
    const reason = input.reason?.trim() ?? "";
    const expectedRegistrationId = input.expectedRegistrationId?.trim() ?? "";
    const idempotencyKey = input.idempotencyKey?.trim() ?? "";
    if (!id || !reason || !expectedRegistrationId || !idempotencyKey) {
      throw new BadRequestException("请填写冲销原因并保留原提交凭据");
    }

    const fingerprint = createHash("sha256").update(JSON.stringify({
      id,
      reason,
      expectedRegistrationId,
      idempotencyKey
    })).digest("hex");

    const run = (onlyReplay: boolean) => this.prisma.$transaction(async tx => {
      await this.requireComprehensiveDirector(tx, actorId);

      const replay = await tx.projectCashReturnRegistration.findUnique({
        where: { reversalIdempotencyKey: idempotencyKey },
        include: { reversalRegistration: { select: { balanceYuan: true } } }
      });
      if (replay) {
        if (replay.id !== id || replay.reversedByUserId !== actorId || replay.reversalReason !== reason) {
          throw new ConflictException("同一冲销凭据不能用于不同的冲销操作");
        }
        return {
          id: replay.id,
          code: replay.code,
          status: "reversed" as const,
          reversedAt: replay.reversedAt!.toISOString(),
          reversalRegistrationId: replay.reversalRegistrationId!,
          registeredBalanceYuan: replay.reversalRegistration!.balanceYuan!.toFixed(4)
        };
      }
      if (onlyReplay) throw new ConflictException("冲销状态已变化，请刷新核对");

      const existing = await tx.projectCashReturnRegistration.findUnique({
        where: { id }
      });
      if (!existing) throw new NotFoundException("项目现金回流记录不存在");
      if (existing.reversedAt !== null) {
        throw new ConflictException("该笔项目现金回流记录已冲销，请勿重复操作");
      }
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原登记人本人可直接冲销该笔项目现金回流记录");
      }

      const account = await tx.registeredFundAccount.findUnique({
        where: { id: existing.accountId }
      });
      if (!account || account.kind !== "public_cash") {
        throw new ConflictException("公共现金账户异常，请刷新后核对");
      }

      await tx.registeredFundAccount.update({
        where: { id: account.id },
        data: { writeRevision: { increment: 1 } }
      });
      await assertPublicCashCustodian(tx, account.id, actorId);

      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      const latest = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id },
        orderBy: { version: "desc" },
        select: { version: true, status: true }
      });
      if (latest?.status === "pending_review") {
        throw rejectedCashReturnWithoutWrite("请先完成公共现金账户的余额更正复核");
      }
      if (!current || current.balanceYuan === null) {
        throw rejectedCashReturnWithoutWrite("公共现金账户余额待核对，暂不可冲销");
      }
      if (current.id !== expectedRegistrationId) {
        throw rejectedCashReturnWithoutWrite("公共现金登记版本已变化，请刷新后重新确认冲销");
      }

      const available = await availableRegisteredBalance(tx, current);
      const allBatches = await tx.fundAccountSourceBatch.findMany({
        where: { registration: { accountId: account.id } },
        select: { id: true, previousSourceBatchId: true }
      });
      const reached = new Set<string>([existing.sourceBatchId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const batch of allBatches) {
          if (batch.previousSourceBatchId && reached.has(batch.previousSourceBatchId) && !reached.has(batch.id)) {
            reached.add(batch.id);
            grew = true;
          }
        }
      }
      const descendants = current.sources.filter(source => reached.has(source.id));
      const debitYuan = centsToYuanDecimal(existing.netCashReceivedCents);
      if (descendants.length !== 1) {
        throw rejectedCashReturnWithoutWrite("该笔回流现金来源批次已变化，无法直接整笔冲销，请先核对资金流水");
      }
      const targetBatch = descendants[0];
      const availableTarget = available.sources.find(source => source.id === targetBatch.id);
      if (
        !availableTarget ||
        targetBatch.amountYuan.lt(debitYuan) ||
        availableTarget.amountYuan.lt(debitYuan) ||
        available.balanceYuan === null ||
        available.balanceYuan.lt(debitYuan)
      ) {
        throw rejectedCashReturnWithoutWrite(
          "该笔回流现金已有部分被实际付款或转款占用，当前剩余可用余额不足，不能直接整笔冲销，请先核对资金流水"
        );
      }

      const nextBalanceYuan = new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).minus(debitYuan);
      if (nextBalanceYuan.lt(0)) {
        throw rejectedCashReturnWithoutWrite("冲销后公共现金余额不能为负，请先核对资金流水");
      }

      const reversalRegistration = await tx.fundAccountBalanceRegistration.create({
        data: {
          accountId: account.id,
          previousRegistrationId: current.id,
          version: latest!.version + 1,
          kind: "cash_return_reversal",
          status: "confirmed",
          balanceYuan: nextBalanceYuan,
          coveredExecutionIds: current.coveredExecutionIds,
          asOfDate: current.asOfDate,
          evidenceReference: `冲销 ${existing.code}：${reason}`,
          reconciliationNote: `冲销项目现金回流登记（${existing.code}）`,
          reason: `项目现金回流冲销（${existing.code}）：${reason}`,
          idempotencyKey: `cash-return-rev:${idempotencyKey}`,
          payloadFingerprint: fingerprint,
          createdByUserId: actorId,
          confirmedByUserId: actorId,
          confirmedAt: new Date()
        }
      });

      await tx.fundAccountSourceBatch.createMany({
        data: current.sources.map(source => ({
          registrationId: reversalRegistration.id,
          lineNo: source.lineNo,
          previousSourceBatchId: source.id,
          sourceStatus: source.sourceStatus,
          sourceName: source.sourceName,
          projectStatus: source.projectStatus,
          projectId: source.projectId,
          amountYuan: source.id === targetBatch.id
            ? new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(debitYuan)
            : source.amountYuan
        }))
      });

      const reversedAt = new Date();
      const updated = await tx.projectCashReturnRegistration.update({
        where: { id: existing.id },
        data: {
          reversedAt,
          reversedByUserId: actorId,
          reversalReason: reason,
          reversalRegistrationId: reversalRegistration.id,
          reversalIdempotencyKey: idempotencyKey
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.reverse",
        businessType: "project_cash_return",
        businessId: updated.id,
        metadata: {
          code: updated.code,
          projectId: updated.projectId,
          accountId: account.id,
          netCashReceivedCents: updated.netCashReceivedCents.toString(),
          grossReturnedAmountCents: updated.grossReturnedAmountCents.toString(),
          handlingFeeAmountCents: updated.handlingFeeAmountCents.toString(),
          reversalReason: reason,
          reversalRegistrationId: reversalRegistration.id
        }
      });

      await tx.$executeRaw`
        SET CONSTRAINTS public."FundAccountBalanceRegistration_cash_return_reversal",
          public."ProjectCashReturnRegistration_reversal_check" IMMEDIATE
      `;

      return {
        id: updated.id,
        code: updated.code,
        status: "reversed" as const,
        reversedAt: reversedAt.toISOString(),
        reversalRegistrationId: reversalRegistration.id,
        registeredBalanceYuan: reversalRegistration.balanceYuan!.toFixed(4)
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    try {
      return await run(false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
        return run(true);
      }
      throw error;
    }
  }

  private normalizeRegisterInput(input: RegisterProjectCashReturnDto) {
    const expectedRegistrationId = input.expectedRegistrationId?.trim();
    const idempotencyKey = input.idempotencyKey?.trim();
    const projectId = input.projectId?.trim();
    const evidenceReference = input.evidenceReference?.trim();
    if (!expectedRegistrationId || !idempotencyKey || !projectId) {
      throw new BadRequestException("请核对所属项目与资金账户状态");
    }
    if (!evidenceReference) {
      throw new BadRequestException("请填写实际到账核对文字依据");
    }
    try {
      requiredPastChinaDate(input.receivedOn, "实际到账日期");
    } catch {
      throw new BadRequestException("实际到账日期请填写真实且不晚于北京时间今天的日期");
    }

    const grossReturnedAmountCents = parseYuanToCents(input.grossReturnedAmountYuan, "回流对应金额", false);
    const netCashReceivedCents = parseYuanToCents(input.netCashReceivedYuan, "实收现金金额", false);
    const handlingFeeAmountCents = parseYuanToCents(input.handlingFeeYuan, "手续费", true);
    if (grossReturnedAmountCents !== netCashReceivedCents + handlingFeeAmountCents) {
      throw new BadRequestException("金额不平衡：回流对应金额必须等于实收现金加上手续费");
    }

    const contractId = input.contractId?.trim() || null;
    const affiliateContractFactId = input.affiliateContractFactId?.trim() || null;
    const linkedCompanyEntityId = input.linkedCompanyEntityId?.trim() || null;
    const counterpartyName = input.counterpartyName?.trim() || null;
    const evidenceFileId = input.evidenceFileId?.trim() || null;
    const note = input.note?.trim() || null;

    if (input.sourceKind === "inside_contract" && affiliateContractFactId) {
      throw new BadRequestException("表内合同不能关联表外合同记录");
    }
    if (input.sourceKind === "outside_contract" && (contractId || linkedCompanyEntityId)) {
      throw new BadRequestException("表外合同不能关联表内合同或我方主体公司");
    }
    if (input.sourceKind === "other" && (contractId || affiliateContractFactId || linkedCompanyEntityId)) {
      throw new BadRequestException("其他来源无需关联合同或我方主体公司");
    }

    return {
      expectedRegistrationId,
      idempotencyKey,
      projectId,
      sourceKind: input.sourceKind,
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId,
      counterpartyName,
      grossReturnedAmountCents,
      netCashReceivedCents,
      handlingFeeAmountCents,
      receivedOn: input.receivedOn,
      reduceOriginalCost: input.reduceOriginalCost ?? true,
      evidenceReference,
      evidenceFileId,
      note
    };
  }

  private async resolveSourceLink(
    tx: Tx,
    projectId: string,
    normalized: ReturnType<FundAccountCashReturnService["normalizeRegisterInput"]>
  ) {
    let contractId: string | null = null;
    let affiliateContractFactId: string | null = null;
    let linkedCompanyEntityId: string | null = null;
    let linkedCompanyNameSnapshot: string | null = null;
    let contractCodeSnapshot: string | null = null;
    let contractNameSnapshot: string | null = null;
    let counterpartyName: string | null = normalized.counterpartyName;

    if (normalized.sourceKind === "inside_contract") {
      if (normalized.contractId) {
        const contract = await tx.contract.findFirst({
          where: { id: normalized.contractId, projectId, voidedAt: null },
          select: {
            id: true,
            code: true,
            temporaryCode: true,
            name: true,
            counterparty: true,
            companyEntityId: true,
            companyEntityName: true
          }
        });
        if (!contract) throw new BadRequestException("所选表内合同不存在、已作废或不属于本项目");
        contractId = contract.id;
        contractCodeSnapshot = contract.code ?? contract.temporaryCode ?? null;
        contractNameSnapshot = contract.name;
        if (!counterpartyName) counterpartyName = contract.counterparty;
        if (normalized.linkedCompanyEntityId && contract.companyEntityId && normalized.linkedCompanyEntityId !== contract.companyEntityId) {
          throw new BadRequestException("所选关联公司与关联合同的签约主体不一致");
        }
        linkedCompanyEntityId = normalized.linkedCompanyEntityId ?? contract.companyEntityId ?? null;
      } else {
        linkedCompanyEntityId = normalized.linkedCompanyEntityId;
      }

      if (linkedCompanyEntityId) {
        const company = await tx.companyEntity.findUnique({
          where: { id: linkedCompanyEntityId },
          select: { id: true, name: true, isActive: true }
        });
        if (!company || !company.isActive) {
          throw new BadRequestException("所选关联我方公司不可用，请重新选择");
        }
        linkedCompanyEntityId = company.id;
        linkedCompanyNameSnapshot = company.name;
      }
    } else if (normalized.sourceKind === "outside_contract" && normalized.affiliateContractFactId) {
      const fact = await tx.projectAffiliateContractFact.findFirst({
        where: { id: normalized.affiliateContractFactId, projectId, status: "confirmed" },
        select: { id: true, externalContractReference: true, counterpartyName: true }
      });
      if (!fact) throw new BadRequestException("所选表外合同不存在、未确认或不属于本项目");
      affiliateContractFactId = fact.id;
      contractCodeSnapshot = fact.externalContractReference;
      contractNameSnapshot = fact.externalContractReference;
      if (!counterpartyName) counterpartyName = fact.counterpartyName;
    }

    return {
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId,
      linkedCompanyNameSnapshot,
      contractCodeSnapshot,
      contractNameSnapshot,
      counterpartyName
    };
  }

  private async nextCode(tx: Tx, receivedOn: string): Promise<string> {
    const dayTag = receivedOn.replaceAll("-", "") || chinaDateOnly().replaceAll("-", "");
    const prefix = `XJHL-${dayTag}-`;
    const latest = await tx.projectCashReturnRegistration.findFirst({
      where: { code: { startsWith: prefix } },
      orderBy: { code: "desc" },
      select: { code: true }
    });
    const lastSeq = latest ? Number.parseInt(latest.code.slice(prefix.length), 10) : 0;
    const nextSeq = Number.isFinite(lastSeq) && lastSeq >= 0 ? lastSeq + 1 : 1;
    return `${prefix}${String(nextSeq).padStart(3, "0")}`;
  }

  private mutationView(
    record: {
      id: string;
      code: string;
      registrationId: string;
      sourceBatchId: string;
      grossReturnedAmountCents: bigint;
      handlingFeeAmountCents: bigint;
      netCashReceivedCents: bigint;
      idempotencyKey: string;
    },
    balanceYuan: Prisma.Decimal
  ) {
    return {
      id: record.id,
      code: record.code,
      idempotencyKey: record.idempotencyKey,
      registrationId: record.registrationId,
      sourceBatchId: record.sourceBatchId,
      grossReturnedAmountYuan: centsToYuanText(record.grossReturnedAmountCents),
      handlingFeeAmountYuan: centsToYuanText(record.handlingFeeAmountCents),
      netCashReceivedYuan: centsToYuanText(record.netCashReceivedCents),
      registeredBalanceYuan: balanceYuan.toFixed(4)
    };
  }

  private activeRoles(tx: Tx, actorId: string) {
    return this.roles.resolveActiveRoleScopesInTransaction(tx, actorId).catch(() => {
      throw new ForbiddenException("当前账号缺少有效公司级岗位");
    });
  }

  private async requireComprehensiveDirector(tx: Tx, actorId: string) {
    const roles = await this.activeRoles(tx, actorId);
    if (!roles.includes("comprehensive_director")) {
      throw new ForbiddenException("项目现金回流登记与冲销仅限综合部主管（公共现金保管人）办理");
    }
    return roles;
  }
}
