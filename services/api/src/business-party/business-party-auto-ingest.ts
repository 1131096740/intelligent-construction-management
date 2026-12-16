import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  businessPartyCategoryForContractType,
  mergeBusinessPartyCategories,
  type BusinessPartyCategoryKey
} from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";

export interface EnsureDownstreamBusinessPartyInput {
  projectId: string;
  actorUserId: string;
  partyName: string;
  contractTypeKey: string | null | undefined;
  businessPartyVersionId?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  address?: string | null;
  bankName?: string | null;
  bankAccountName?: string | null;
  bankAccountNo?: string | null;
  sourceLabel: string;
  sourceBusinessType: string;
  sourceBusinessId?: string | null;
}

export interface EnsureDownstreamBusinessPartyResult {
  businessPartyId: string;
  businessPartyVersionId: string;
  name: string;
  categories: BusinessPartyCategoryKey[];
  created: boolean;
  categoryAdded: boolean;
}

export function normalizeBusinessPartyName(value: string): string {
  const normalized = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!normalized) {
    throw new BadRequestException("请填写下游合作单位名称");
  }
  if (Array.from(normalized).length > 100) {
    throw new BadRequestException("合作单位名称不能超过 100 个字符");
  }
  for (const character of normalized) {
    if (/\p{Cc}/u.test(character) && !/\s/u.test(character)) {
      throw new BadRequestException("合作单位名称包含不受支持的控制字符");
    }
  }
  return normalized;
}

function optionalText(value: string | null | undefined): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || undefined;
}

async function assertNotOwnCompanyOrProjectEnterprise(
  tx: Prisma.TransactionClient,
  projectId: string,
  normalizedName: string,
  candidateBusinessPartyId?: string | null,
  candidateBusinessPartyVersionId?: string | null
) {
  if (typeof tx.companyEntityVersion?.findFirst === "function") {
    const ownCompany = await tx.companyEntityVersion.findFirst({
      where: { name: normalizedName },
      select: { id: true }
    });
    if (ownCompany) {
      throw new BadRequestException(
        "该单位与我方公司主体档案一致，不能作为下游合作单位入档"
      );
    }
  }

  if (typeof tx.projectAffiliateAssignment?.findMany === "function") {
    const assignments = await tx.projectAffiliateAssignment.findMany({
      where: { projectId, assignmentKind: "external_affiliate" },
      select: {
        businessPartyId: true,
        businessPartyVersionId: true,
        affiliateNameSnapshot: true
      }
    });
    for (const assignment of assignments) {
      const assignmentName = assignment.affiliateNameSnapshot
        .normalize("NFC")
        .trim()
        .replace(/\s+/gu, " ");
      if (
        assignmentName === normalizedName ||
        (candidateBusinessPartyId && assignment.businessPartyId === candidateBusinessPartyId) ||
        (candidateBusinessPartyVersionId &&
          assignment.businessPartyVersionId === candidateBusinessPartyVersionId)
      ) {
        throw new BadRequestException(
          "该单位属于本项目施工企业，不能作为下游合作单位入档"
        );
      }
    }
  }
}

/**
 * 合同正式入台账（已签补录保存或新签审批通过归档生效）时，自动将下游单位写入或关联到
 * 合作单位档案（BusinessParty），并按合同类型追加多标签分类（不覆盖既有标签或信用代码）。
 * 严禁把任何我方参与公司或项目施工企业自动入档为下游合作单位。
 */
export async function ensureDownstreamBusinessPartyInTransaction(
  tx: Prisma.TransactionClient,
  input: EnsureDownstreamBusinessPartyInput,
  audit?: Pick<AuditService, "record">
): Promise<EnsureDownstreamBusinessPartyResult | null> {
  if (
    typeof tx.businessParty?.findUnique !== "function" ||
    typeof tx.businessParty?.create !== "function" ||
    typeof tx.businessPartyVersion?.findFirst !== "function"
  ) {
    return null;
  }

  const normalizedName = normalizeBusinessPartyName(input.partyName);
  const targetCategory = businessPartyCategoryForContractType(input.contractTypeKey);

  // Serialize BusinessParty name upsert using the same advisory lock as BusinessParty migration
  if (typeof tx.$executeRaw === "function") {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(190731, 43)`);
  }

  const requestedVersionId = optionalText(input.businessPartyVersionId);
  if (requestedVersionId && typeof tx.businessPartyVersion?.findUnique === "function") {
    const version = await tx.businessPartyVersion.findUnique({
      where: { id: requestedVersionId }
    });
    if (!version) {
      throw new BadRequestException("所选下游合作单位档案版本不存在，请刷新后重试");
    }
    const party = await tx.businessParty.findUnique({
      where: { id: version.businessPartyId }
    });
    if (!party) {
      throw new BadRequestException("所选下游合作单位档案不存在，请刷新后重试");
    }
    await assertNotOwnCompanyOrProjectEnterprise(
      tx,
      input.projectId,
      normalizedName,
      party.id,
      version.id
    );
    const currentCategories = Array.isArray(party.categories) ? party.categories : [];
    const mergedCategories = mergeBusinessPartyCategories(currentCategories, [targetCategory]);
    const categoryAdded = mergedCategories.length > currentCategories.length;
    if (categoryAdded && typeof tx.businessParty.update === "function") {
      await tx.businessParty.update({
        where: { id: party.id },
        data: { categories: mergedCategories }
      });
    }
    return {
      businessPartyId: party.id,
      businessPartyVersionId: version.id,
      name: party.name,
      categories: mergedCategories,
      created: false,
      categoryAdded
    };
  }

  await assertNotOwnCompanyOrProjectEnterprise(tx, input.projectId, normalizedName);

  const existingParty = await tx.businessParty.findUnique({
    where: { normalizedName }
  });

  if (existingParty) {
    await assertNotOwnCompanyOrProjectEnterprise(
      tx,
      input.projectId,
      normalizedName,
      existingParty.id
    );
    if (existingParty.status !== "active") {
      throw new BadRequestException(
        `合作单位「${existingParty.name}」已停用，请先启用或改选其他下游合作单位`
      );
    }
    const currentCategories = Array.isArray(existingParty.categories)
      ? existingParty.categories
      : [];
    const mergedCategories = mergeBusinessPartyCategories(currentCategories, [targetCategory]);
    const categoryAdded = mergedCategories.length > currentCategories.length;
    if (categoryAdded && typeof tx.businessParty.update === "function") {
      await tx.businessParty.update({
        where: { id: existingParty.id },
        data: { categories: mergedCategories }
      });
    }
    let latestVersion = await tx.businessPartyVersion.findFirst({
      where: { businessPartyId: existingParty.id },
      orderBy: { versionNo: "desc" }
    });
    if (!latestVersion && typeof tx.businessPartyVersion.create === "function") {
      latestVersion = await tx.businessPartyVersion.create({
        data: {
          businessPartyId: existingParty.id,
          versionNo: 1,
          snapshot: {
            type: "organization",
            name: existingParty.name,
            ...(existingParty.unifiedSocialCreditCode
              ? { unifiedSocialCreditCode: existingParty.unifiedSocialCreditCode }
              : { creditCodePending: true }),
            attachments: []
          },
          createdByUserId: input.actorUserId
        }
      });
    }
    if (!latestVersion) {
      throw new BadRequestException("合作单位档案版本不完整，请联系管理员核对");
    }
    return {
      businessPartyId: existingParty.id,
      businessPartyVersionId: latestVersion.id,
      name: existingParty.name,
      categories: mergedCategories,
      created: false,
      categoryAdded
    };
  }

  const createdParty = await tx.businessParty.create({
    data: {
      type: "organization",
      name: normalizedName,
      normalizedName,
      unifiedSocialCreditCode: null,
      categories: [targetCategory],
      autoCreatedSource: input.sourceLabel,
      status: "active",
      createdByUserId: input.actorUserId
    }
  });

  const snapshot: Record<string, unknown> = {
    type: "organization",
    name: normalizedName,
    creditCodePending: true,
    autoCreatedSource: input.sourceLabel,
    attachments: []
  };
  const contactName = optionalText(input.contactName);
  const contactPhone = optionalText(input.contactPhone);
  const address = optionalText(input.address);
  const bankName = optionalText(input.bankName);
  const bankAccountName = optionalText(input.bankAccountName);
  const bankAccountNo = optionalText(input.bankAccountNo);
  if (contactName) snapshot.contactName = contactName;
  if (contactPhone) snapshot.contactPhone = contactPhone;
  if (address) snapshot.address = address;
  if (bankName) snapshot.bankName = bankName;
  if (bankAccountName) snapshot.bankAccountName = bankAccountName;
  if (bankAccountNo) snapshot.bankAccountNo = bankAccountNo;

  const createdVersion = await tx.businessPartyVersion.create({
    data: {
      businessPartyId: createdParty.id,
      versionNo: 1,
      snapshot: snapshot as Prisma.InputJsonValue,
      createdByUserId: input.actorUserId
    }
  });

  if (audit) {
    await audit.record(tx, {
      actorUserId: input.actorUserId,
      action: "business_party.auto_create_from_contract",
      businessType: "business_party",
      businessId: createdParty.id,
      metadata: {
        projectId: input.projectId,
        businessPartyId: createdParty.id,
        businessPartyVersionId: createdVersion.id,
        name: normalizedName,
        categories: [targetCategory],
        sourceLabel: input.sourceLabel,
        sourceBusinessType: input.sourceBusinessType,
        sourceBusinessId: input.sourceBusinessId ?? null,
        creditCodePending: true
      }
    });
  }

  return {
    businessPartyId: createdParty.id,
    businessPartyVersionId: createdVersion.id,
    name: createdParty.name,
    categories: [targetCategory],
    created: true,
    categoryAdded: true
  };
}
