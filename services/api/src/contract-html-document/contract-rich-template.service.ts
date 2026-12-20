import { ConflictException, ForbiddenException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { CompanyRoleResolverService, COMPANY_ROLE_RESOLUTION_ERROR } from "../auth/company-role-resolver.service";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { CONTRACT_HTML_TEMPLATE_KEYS, type ContractHtmlTemplateKey, type ContractRichTemplateContent } from "./contract-html-document.types";
import { ContractHtmlPdfService } from "./contract-html-pdf.service";
import { builtInContractRichTemplate, renderContractHtmlTemplate, type ContractHtmlForm } from "./contract-html-template.renderer";
import { parseContractRichTemplate, readContractRichTemplateState, RICH_TEMPLATE_CODE_PREFIX, RICH_TEMPLATE_STORAGE_TYPE } from "./contract-rich-template.store";

const SAMPLE_ITEMS = {
  material_purchase: ["螺纹钢", "HRB400E Φ20", "吨", 60, 4000],
  equipment_rental: ["履带式挖掘机租赁", "20 吨级", "台班", 60, 1800],
  labor_subcontract: ["地下室钢筋安装", "按施工图计量", "吨", 120, 650],
  professional_subcontract: ["地下室防水专业分包", "SBS改性沥青防水卷材", "平方米", 2000, 85],
  generic: ["施工场地临时防护", "按验收记录计量", "平方米", 600, 130],
  change_supplement: ["新增钢筋供应", "HRB400E Φ20", "吨", 12, 4000]
} as const;

@Injectable()
export class ContractRichTemplateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly pdf: ContractHtmlPdfService
  ) {}

  private async assertReader(tx: Pick<Prisma.TransactionClient, "user" | "userPosition" | "position">, userId: string) {
    const roles = await new CompanyRoleResolverService(this.prisma).resolveActiveRoleScopesInTransaction(tx, userId)
      .catch(() => { throw new ForbiddenException(COMPANY_ROLE_RESOLUTION_ERROR); });
    if (!roles.some(role => role === "contract_director" || role === "super_admin" || role === "chairman")) {
      throw new ForbiddenException("只有合同主管、董事长或系统管理员可以查看合同正文模板");
    }
    return roles;
  }

  private async assertManager(tx: Pick<Prisma.TransactionClient, "user" | "userPosition" | "position">, userId: string) {
    const roles = await new CompanyRoleResolverService(this.prisma).resolveActiveRoleScopesInTransaction(tx, userId)
      .catch(() => { throw new ForbiddenException(COMPANY_ROLE_RESOLUTION_ERROR); });
    if (!roles.some(role => role === "contract_director" || role === "super_admin")) {
      throw new ForbiddenException("只有合同主管或系统管理员可以维护合同正文模板");
    }
  }

  async getEditCapability(actor: string) {
    const roles = await this.assertReader(this.prisma, actor);
    return { canEdit: roles.some(role => role === "contract_director" || role === "super_admin") };
  }

  async list(actor: string) {
    return this.prisma.$transaction(async tx => {
      await this.assertReader(tx, actor);
      const roots = await tx.contractBusinessTemplate.findMany({
        where: { contractTypeKey: RICH_TEMPLATE_STORAGE_TYPE, code: { in: CONTRACT_HTML_TEMPLATE_KEYS.map(key => RICH_TEMPLATE_CODE_PREFIX + key) } },
        select: { id: true, code: true }
      });
      const versions = roots.length ? await tx.contractBusinessTemplateVersion.findMany({
        where: { templateId: { in: roots.map(root => root.id) }, versionNo: 1, status: "published" },
        select: { templateId: true, clauseSchema: true }
      }) : [];
      return CONTRACT_HTML_TEMPLATE_KEYS.map(key => {
        const root = roots.find(item => item.code === RICH_TEMPLATE_CODE_PREFIX + key);
        const state = readContractRichTemplateState(versions.find(item => item.templateId === root?.id)?.clauseSchema);
        return this.definition(key, state.revision, state.override);
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async publish(key: ContractHtmlTemplateKey, actor: string, expectedRevision: number, content: unknown) {
    return this.write(key, actor, expectedRevision, parseContractRichTemplate(content));
  }

  async reset(key: ContractHtmlTemplateKey, actor: string, expectedRevision: number) {
    return this.write(key, actor, expectedRevision, undefined);
  }

  private async write(key: ContractHtmlTemplateKey, actor: string, expectedRevision: number, override: ContractRichTemplateContent | undefined) {
    const code = RICH_TEMPLATE_CODE_PREFIX + key;
    return this.prisma.$transaction(async tx => {
      await this.assertManager(tx, actor);
      await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${code}, 0))::text`);
      const root = await tx.contractBusinessTemplate.findUnique({ where: { code } });
      if (root && root.contractTypeKey !== RICH_TEMPLATE_STORAGE_TYPE) {
        throw new ConflictException("合同正文模板标识已被占用，请联系管理员核对");
      }
      const previous = root ? await tx.contractBusinessTemplateVersion.findUnique({
        where: { templateId_versionNo: { templateId: root.id, versionNo: 1 } }
      }) : null;
      const state = readContractRichTemplateState(previous?.clauseSchema);
      if (state.revision !== expectedRevision) throw new ConflictException("模板已更新，请重新读取后核对修改");
      if (!override && !state.override) return this.definition(key, state.revision);
      const template = root ?? await tx.contractBusinessTemplate.create({
        data: { code, name: builtInContractRichTemplate(key).title, contractTypeKey: RICH_TEMPLATE_STORAGE_TYPE, status: "published", createdByUserId: actor }
      });
      const revision = state.revision + 1;
      const clauseSchema = { revision, override: override ? { ...override, clauses: override.clauses.map(clause => [...clause]) } : null };
      const publication = { clauseSchema, publishedByUserId: actor, publishedAt: new Date() };
      if (previous) {
        await tx.contractBusinessTemplateVersion.update({ where: { id: previous.id }, data: publication });
      } else {
        await tx.contractBusinessTemplateVersion.create({
          data: { templateId: template.id, versionNo: 1, status: "published", fieldSchema: [], billSchema: [], attachmentSchema: [], validationSchema: [], ...publication }
        });
      }
      await this.audit.record(tx, {
        actorUserId: actor, action: "contract.rich_template.update", businessType: "contract_business_template",
        businessId: template.id, metadata: { templateKey: key, revision, operation: override ? "publish" : "reset" }
      });
      return this.definition(key, revision, override);
    });
  }

  async preview(key: ContractHtmlTemplateKey, actor: string, input: unknown) {
    await this.assertManager(this.prisma, actor);
    const content = parseContractRichTemplate(input);
    const [itemName, specification, unit, quantity, unitPrice] = SAMPLE_ITEMS[key];
    const change = key === "change_supplement";
    const itemAmount = BigInt(quantity * unitPrice * 100);
    const baseVersion = { amountCents: 24_000_000n, amountYuan: null, amountLimitType: "capped" };
    const form: ContractHtmlForm = {
      contract: { name: change ? "滨河产业园项目钢材采购合同" : "", code: "HT-20261201-028", temporaryCode: null,
        companyEntityName: "华晟建设有限公司", counterparty: "城川工程服务有限公司", contractTypeKey: key },
      version: { changeType: change ? "supplement" : "original", changeReason: change ? "按设计变更单增加地下室钢筋用量" : null,
        draftData: { fieldValues: { signingDate: "2026-12-06", changeSigningDate: "2026-12-06", deliveryLocation: "滨河产业园二期项目现场" } },
        clauseSnapshot: [], amountCents: change ? baseVersion.amountCents + itemAmount : itemAmount,
        amountYuan: null, amountLimitType: "capped", invoiceType: "vat_special",
        taxMode: "single_rate", defaultTaxRatePercent: new Prisma.Decimal(key === "labor_subcontract" || key === "professional_subcontract" ? 9 : 13) },
      baseVersion: change ? baseVersion : null,
      projectName: "滨河产业园二期",
      parties: [
        { roleKey: "party_a", snapshot: { name: "华晟建设有限公司", address: "滨河路 18 号", contactName: "陈工" } },
        { roleKey: "party_b", snapshot: { name: "城川工程服务有限公司", address: "建设路 96 号", contactName: "刘工" } }
      ],
      bills: [{ name: change ? "补充协议调整清单" : "合同计价清单", pricingMode: "tax_inclusive",
        rows: [{ itemName, specification, unit, quantity: new Prisma.Decimal(quantity), unitPrice: new Prisma.Decimal(unitPrice),
          taxInclusiveAmountCents: itemAmount, taxInclusiveAmountYuan: null }] }],
      paymentText: "双方验收并确认结算金额，乙方开具约定发票后，甲方在 30 日内支付。",
      paymentStages: []
    };
    const { html } = renderContractHtmlTemplate(form, key, content);
    return this.pdf.render('<p style="text-align: center">合同正文样张</p>' + html, [], { draftWatermark: true });
  }

  private definition(key: ContractHtmlTemplateKey, revision: number, override?: ContractRichTemplateContent) {
    const defaults = builtInContractRichTemplate(key);
    return { key, revision, customized: override !== undefined, builtInTitle: defaults.title, content: override ?? defaults };
  }
}
