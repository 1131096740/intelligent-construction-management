import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { recordValue, type ContractHtmlTemplateKey, type ContractRichTemplateContent } from "./contract-html-document.types";

export const RICH_TEMPLATE_CODE_PREFIX = "contract.rich_body.";
export const RICH_TEMPLATE_STORAGE_TYPE = "rich_contract_body";

export function parseContractRichTemplate(value: unknown): ContractRichTemplateContent {
  const input = recordValue(value);
  function plainText(value: unknown, label: string, max: number, required = true) {
    // eslint-disable-next-line no-control-regex -- Preserve line breaks and remove control characters from template text.
    const clean = typeof value === "string" ? value.replace(/\r\n?/gu, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "").trim() : null;
    if (clean === null || clean.length > max || required && !clean) {
      throw new BadRequestException(`${label}需${required ? "填写且" : ""}控制在 ${max} 字以内`);
    }
    return clean;
  }

  if (!Array.isArray(input.clauses) || input.clauses.length > 20) {
    throw new BadRequestException("标准条款最多可保存 20 条");
  }
  return {
    title: plainText(input.title, "模板标题", 200),
    introduction: plainText(input.introduction, "合同开头", 3000, false),
    clauses: input.clauses.map((clause: unknown) => {
      if (!Array.isArray(clause) || clause.length !== 2) throw new BadRequestException("请填写标准条款的标题和内容");
      return [plainText(clause[0], "条款标题", 120), plainText(clause[1], "条款内容", 5000)] as const;
    }),
    signatureNote: plainText(input.signatureNote, "签署说明", 1000, false)
  };
}

export function isContractRichTemplateState(value: unknown): value is { revision: number; override: unknown } {
  const state = recordValue(value);
  return typeof state.revision === "number" && Number.isSafeInteger(state.revision) &&
    state.revision >= 1 && Object.hasOwn(state, "override");
}

export function readContractRichTemplateState(value: unknown) {
  if (!isContractRichTemplateState(value)) return { revision: 0, override: undefined };
  return {
    revision: value.revision,
    override: value.override === null ? undefined : parseContractRichTemplate(value.override)
  };
}

export async function findContractRichTemplateOverride(tx: Prisma.TransactionClient, key: ContractHtmlTemplateKey) {
  const template = await tx.contractBusinessTemplate.findUnique({
    where: { code: RICH_TEMPLATE_CODE_PREFIX + key },
    select: { id: true, contractTypeKey: true }
  });
  if (template?.contractTypeKey !== RICH_TEMPLATE_STORAGE_TYPE) return undefined;
  const version = await tx.contractBusinessTemplateVersion.findUnique({
    where: { templateId_versionNo: { templateId: template.id, versionNo: 1 } },
    select: { clauseSchema: true, status: true }
  });
  return version?.status === "published" ? readContractRichTemplateState(version.clauseSchema).override : undefined;
}
