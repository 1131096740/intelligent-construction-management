import { createHash } from "node:crypto";
import { Prisma, type Contract, type ContractBill, type ContractBillRow, type ContractPartySnapshot, type ContractVersion, type PaymentTermsStage } from "@prisma/client";
import {
  contractInvoiceTypeLabel, formatNotionBillCell, formatNotionBillMoney, notionBillTaxBreakdown,
  notionBillTaxRates, notionBillTotalFields, readBillTaxRate
} from "@jiangkong/shared-domain";
import { formatChineseUppercaseMoney, formatMoneyCents } from "../contract-document/contract-docx-renderer";
import { escapeContractHtml } from "./contract-html-sanitizer";
import { recordValue, resolveContractHtmlTemplateKey, type ContractHtmlTemplateKey, type ContractRichTemplateContent } from "./contract-html-document.types";

import {
  computeSimpleSourceSha256, resolveSimpleChangeDeltaYuan, resolveSimpleChangeDirection,
  type NotionBillDocument, type SimpleContractForm, type SimpleQualificationSourceRef
} from "./contract-simple-workbench.types";

export interface ContractHtmlForm {
  simple?: {
    form: SimpleContractForm;
    notionBill: NotionBillDocument;
    qualificationFiles?: readonly SimpleQualificationSourceRef[];
    original?: { name: string; code: string; currentEffectiveAmountYuan?: string | null; isUnlimited?: boolean };
  };
  contract: Pick<Contract, "name" | "code" | "temporaryCode" | "companyEntityName" | "counterparty" | "contractTypeKey">;
  version: Pick<ContractVersion, "draftData" | "clauseSnapshot" | "amountCents" | "amountYuan" |
    "amountLimitType" | "invoiceType" | "defaultTaxRatePercent" | "taxMode" | "changeType" | "changeReason">;
  baseVersion?: Pick<ContractVersion, "amountCents" | "amountYuan" | "amountLimitType"> | null;
  projectName: string;
  parties: Pick<ContractPartySnapshot, "roleKey" | "snapshot">[];
  bills: (Pick<ContractBill, "name" | "pricingMode"> & {
    rows: Pick<ContractBillRow, "itemName" | "specification" | "unit" | "quantity" | "unitPrice" |
      "taxInclusiveAmountCents" | "taxInclusiveAmountYuan">[];
  })[];
  paymentText: string;
  paymentStages: Pick<PaymentTermsStage, "name" | "ratioBps" | "fixedAmountCents" | "triggerEvent" |
    "dueDays" | "originalText" | "requiresInvoice">[];
}

const TEMPLATE_CLAUSES: Record<ContractHtmlTemplateKey, { title: string; clauses: readonly (readonly [string, string])[] }> = {
  material_purchase: {
    title: "材料采购合同",
    clauses: [
      ["质量与验收", "乙方应按约定的品名、规格、质量标准提供材料和随货检验资料。甲方按约定清点和验收，签收仅确认到货情况，乙方仍应承担约定的质量责任。"],
      ["交货与运输", "乙方应按双方约定的地点、时间和批次交货，并事先通知甲方安排接收。运输、装卸及风险承担按双方书面约定执行。"]
    ]
  },
  equipment_rental: {
    title: "机械设备租赁合同",
    clauses: [
      ["进退场与租期", "乙方应按约定办理设备交接、进场和退场。双方共同记录设备状态及实际使用时间，租赁费用按经确认的计量记录和约定单价计算。"],
      ["设备验收与安全", "乙方应提供符合安全使用条件的设备和有效检验资料。双方按约定分工承担保养、故障处理及操作人员管理责任。"]
    ]
  },
  labor_subcontract: {
    title: "劳务分包合同",
    clauses: [
      ["施工范围与进度", "乙方应按确认的施工范围、施工方案和进度要求组织作业。工作量及变更须经双方按约定书面确认。"],
      ["质量、安全与用工", "乙方应按施工图纸、技术交底及验收规范组织施工，落实现场安全和人员管理，并依法履行用工及工资支付义务。"]
    ]
  },
  professional_subcontract: {
    title: "专业分包合同",
    clauses: [
      ["专业分包范围与进度", "乙方应具备相应专业分包资质，按确认的施工图纸、专业分包范围、施工方案及工期进度要求组织施工。工程量及设计变更须经双方按约定书面确认。"],
      ["质量、安全与验收", "乙方应按国家及行业施工规范、设计文件和技术交底施工，落实安全生产、文明施工及人员管理责任，竣工验收合格并移交完整竣工资料后按约定办理结算与质保。"]
    ]
  },
  generic: {
    title: "其他合同",
    clauses: [
      ["履行标准与期限", "双方应按合同及经确认的书面附件约定的范围、标准、地点和期限履行义务。确需变更的，应及时协商并形成书面记录。"],
      ["交付与验收", "乙方完成交付后应及时通知甲方验收并提供约定资料。甲方应按约定核验并反馈结果，双方对需整改事项书面确认。"]
    ]
  },
  change_supplement: {
    title: "合同补充协议",
    clauses: [
      ["变更范围", "双方同意按本协议明确的调整事项执行。原合同未变更的条款继续有效。"],
      ["协议效力", "本协议是原合同的组成部分。就本协议明确变更的事项，以本协议为准。"]
    ]
  }
};

export function builtInContractRichTemplate(key: ContractHtmlTemplateKey): ContractRichTemplateContent {
  const template = TEMPLATE_CLAUSES[key];
  return {
    title: template.title,
    introduction: key === "change_supplement"
      ? "双方就原合同的调整事项协商一致，订立本协议。"
      : "双方就本合同约定的事项协商一致，订立本合同。",
    clauses: key === "change_supplement" ? template.clauses : [
      ...template.clauses,
      ["安全与责任", "双方应遵守现场管理要求，按约定落实安全防护。因一方违约或过错造成损失的，由责任方依法承担相应责任。"],
      ["违约与争议解决", "一方未依约履行的，应及时采取补救措施并依法承担违约责任。争议先由双方协商，协商不成的，依法向有管辖权的人民法院提起诉讼。"],
      ["合同份数与生效", "本合同经双方法定代表人或委托代理人签署并盖章后生效。合同正本份数及各方持有份数由双方填写确认。"]
    ],
    signatureNote: "双方签署并盖章。"
  };
}

const text = (value: unknown): string => typeof value === "string"
  ? value.replace(/\r\n?/gu, "\n").trim()
  : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const first = (...values: unknown[]) => values.map(text).find(Boolean) ?? "";
const e = (value: string) => escapeContractHtml(value).replace(/\n/gu, "<br>");
const shown = (value: string) => e(value || "待填写");
const CHINESE_ORDINALS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"] as const;
const SUB_CLAUSE_PREFIX = /^[（(][一二三四五六七八九十]+[）)]|^\d+\.\d+/u;
const ARTICLE_PREFIX = /^第[一二三四五六七八九十百]+条/u;

function stripFileExtension(name: string) {
  return name.replace(/\.(?:pdf|png|jpe?g|webp)$/iu, "").trim() || name;
}

function subHeading(label: string, index: number) {
  const clean = label.trim();
  if (SUB_CLAUSE_PREFIX.test(clean)) return clean;
  const ordinal = CHINESE_ORDINALS[index] ?? String(index + 1);
  return `（${ordinal}）${clean}`;
}

function articleHeading(articleIndex: number, title: string) {
  const clean = title.trim();
  if (ARTICLE_PREFIX.test(clean)) return clean;
  const ordinal = CHINESE_ORDINALS[articleIndex - 1] ?? String(articleIndex);
  return `第${ordinal}条  ${clean}`;
}

const paragraph = (value: string) => `<p>${e(value)}</p>`;
const row = (values: string[]) => `<tr>${values.map((value) => `<td><p>${shown(value)}</p></td>`).join("")}</tr>`;
const billRow = (values: string[]) => `<tr>${values.map((value, index) => {
  const cls = index >= 4 ? ' class="num-col"' : index === 0 || index === 3 ? ' class="center-col"' : "";
  return `<td${cls}><p${cls}>${shown(value)}</p></td>`;
}).join("")}</tr>`;
const header = (values: string[]) => `<thead><tr>${values.map((value) => `<th><p>${e(value)}</p></th>`).join("")}</tr></thead>`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function richBodyContentSha256(title: string, html: string) {
  return hash(JSON.stringify([title, html]));
}

export function recommendedContractHtmlTemplate(form: Pick<ContractHtmlForm, "contract" | "version" | "simple">): ContractHtmlTemplateKey {
  if (form.simple) return resolveContractHtmlTemplateKey(form.simple.form.contractTypeKey);
  if (form.version.changeType !== "original") return "change_supplement";
  const businessType = first(recordValue(recordValue(form.version.draftData).contractBasics).businessType, form.contract.contractTypeKey);
  return resolveContractHtmlTemplateKey(businessType);
}

function parseExactYuanToUnits4(exact: string): bigint {
  const trimmed = exact.trim();
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  const units = BigInt(whole || "0") * 10_000n + BigInt(fraction.padEnd(4, "0").slice(0, 4));
  return negative ? -units : units;
}

function decimalToCentsBigInt(value: Prisma.Decimal.Value): bigint {
  return BigInt(
    new Prisma.Decimal(value)
      .mul(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toFixed(0)
  );
}

function displayAmount(cents: bigint | null, exact?: string) {
  if (exact === undefined) return cents === null ? "" : formatMoneyCents(cents);
  const units = parseExactYuanToUnits4(exact);
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const base = `${negative ? "-" : ""}${formatMoneyCents(abs / 100n)}`;
  const remainder = (abs % 100n).toString().padStart(2, "0").replace(/0+$/u, "");
  return base + remainder;
}

function uppercaseAmount(cents: bigint, exact?: string) {
  if (exact === undefined) {
    if (cents < 0n) {
      return `负${formatChineseUppercaseMoney(-cents)}`;
    }
    return formatChineseUppercaseMoney(cents);
  }
  const units = parseExactYuanToUnits4(exact);
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const centsPart = abs / 100n;
  const low = Number(abs % 100n);
  const prefix = negative ? "负" : "";
  if (!low) {
    return `${prefix}${formatChineseUppercaseMoney(centsPart)}`;
  }
  const yuan = centsPart / 100n;
  const jiao = Number((centsPart / 10n) % 10n);
  const fen = Number(centsPart % 10n);
  const li = Math.floor(low / 10);
  const hao = low % 10;
  const digits = "零壹贰叁肆伍陆柒捌玖";
  const base = formatChineseUppercaseMoney(centsPart).replace(/整$/u, "");
  const fractionDigits = [jiao, fen, li, hao];
  let previous = -1;
  for (let index = 0; index < 2; index += 1) {
    if (fractionDigits[index]! > 0) previous = index;
  }
  let suffix = "";
  const extraUnits = ["厘", "毫"];
  for (let index = 2; index < 4; index += 1) {
    const digit = fractionDigits[index]!;
    if (digit === 0) continue;
    if ((previous < 0 && yuan > 0n) || (previous >= 0 && index > previous + 1)) {
      suffix += digits[0];
    }
    suffix += `${digits[digit]}${extraUnits[index - 2]}`;
    previous = index;
  }
  return `${prefix}${base}${suffix}`;
}

function invoiceLabel(code: unknown) {
  if (code === "vat_general" || code === "vat_special") return contractInvoiceTypeLabel(code);
  return code === "none" ? "无票" : "";
}

function normalizedForm(form: ContractHtmlForm) {
  const { contract, version } = form;
  const draft = recordValue(version.draftData);
  const basics = recordValue(draft.contractBasics);
  const fields = { ...draft, ...recordValue(draft.fieldValues) };
  const selection = recordValue(draft.companyEntitySelection);
  const bank = recordValue(draft.companyBankBinding);
  const bankValues = bank.companyEntityId === selection.id &&
    (bank.companyEntityVersionId ? bank.companyEntityVersionId === selection.versionId : bank.companyEntityVersionNo === selection.versionNo)
    ? recordValue(bank.values) : {};
  const rawParties = (role: string) => form.parties.filter((item) => item.roleKey === role).map((item) => recordValue(item.snapshot));
  const partyA = rawParties("party_a");
  const partyB = rawParties("party_b");
  if (basics.relationship !== "outside" && text(selection.name)) {
    const registeredParty = partyA.find((party) => text(party.name) === text(selection.name) &&
      text(party.unifiedSocialCreditCode) === text(selection.unifiedSocialCreditCode));
    partyA.splice(0, partyA.length, {
      legalRepresentative: registeredParty?.legalRepresentative,
      authorizedAgentName: registeredParty?.authorizedAgentName,
      contactName: registeredParty?.contactName,
      contactPhone: registeredParty?.contactPhone,
      ...selection,
      ...bankValues
    });
  }
  if (!partyA.length) partyA.push({ name: contract.companyEntityName });
  if (!partyB.length) partyB.push({ name: contract.counterparty });
  const invoice = invoiceLabel(version.invoiceType ?? basics.invoiceStatus);
  const taxRate = version.taxMode === "multiple_rate" ? "按清单各项适用税率执行"
    : version.defaultTaxRatePercent == null ? "" : `${version.defaultTaxRatePercent.toString()}%`;
  const parties = [partyA, partyB].map((group) => group.map((party) => [
    text(party.name), first(party.unifiedSocialCreditCode, party.creditCode), text(party.legalRepresentative),
    text(party.authorizedAgentName), first(party.contactName, party.contactPerson), text(party.contactPhone),
    first(party.address, party.registeredAddress), first(party.openingBank, party.bankName),
    text(party.bankAccount), text(party.paymentBank), text(party.paymentAccount),
    invoiceLabel(party.invoiceType) || invoice, taxRate, text(party.bankAccountName)
  ]));
  const clauses = (Array.isArray(version.clauseSnapshot) ? version.clauseSnapshot : []).flatMap((raw) => {
    const clause = recordValue(raw);
    if (clause.enabled === false) return [];
    const content = first(recordValue(clause.content).text, clause.content, clause.text);
    return content ? [{ label: first(clause.title, clause.label), content }] : [];
  });
  const exact = version.amountYuan?.toFixed(4);
  const amountKnown = version.amountLimitType !== "unlimited" && (exact !== undefined || version.amountCents !== 0n || version.changeType !== "original");
  const signDate = version.changeType === "original" ? first(fields.signingDate, fields.signedOn, fields.signDate)
    : text(fields.changeSigningDate);
  const scope = [
    ["合同范围", first(fields.contractScope, fields.scopeDescription, fields.scope, fields.workScope, fields.workContent, fields.purchaseScope, fields.constructionScope, fields.businessSummary)],
    ["履行地点", first(fields.deliveryLocation, fields.useLocation, fields.constructionLocation, fields.workLocation)],
    ["履行期限", first(fields.deliveryDeadline, fields.deliveryDate, fields.deliveryPeriod, fields.rentalPeriod, fields.constructionPeriod, fields.performancePeriod)],
    ["租赁开始日期", text(fields.rentalStartDate)],
    ["租赁结束日期", text(fields.rentalEndDate)],
    ["计划开工日期", text(fields.plannedStartDate)],
    ["计划完工日期", text(fields.plannedEndDate)],
    ["质量标准", text(fields.qualityStandard)],
    ["结算约定", first(basics.settlementText, fields.settlementText, fields.settlementMethod)],
    ["结算周期", text(fields.settlementCycle)]
  ].filter(([, value]) => value);
  return {
    ...(version.changeType !== "original" && {
      change: {
        originalTitle: text(contract.name),
        reason: text(version.changeReason),
        before: form.baseVersion && (form.baseVersion.amountLimitType === "unlimited" || form.baseVersion.amountLimitType === "uncapped" ? "无固定总价"
          : `人民币（小写）¥${displayAmount(form.baseVersion.amountCents, form.baseVersion.amountYuan?.toFixed(4))}元，（大写）${uppercaseAmount(form.baseVersion.amountCents, form.baseVersion.amountYuan?.toFixed(4))}。`)
      }
    }),
    businessType: first(basics.businessType, contract.contractTypeKey),
    name: first(draft.contractName, contract.name),
    code: first(contract.code, contract.temporaryCode),
    projectName: first(form.projectName, fields.projectName),
    signDate,
    parties,
    scope,
    invoice,
    taxRate,
    pricing: basics.amountBasis === "tax_exclusive" ? "不含税" : "含税",
    amount: amountKnown ? displayAmount(version.amountCents, exact) : "",
    uppercase: amountKnown ? uppercaseAmount(version.amountCents, exact) : "",
    uncapped: version.amountLimitType === "unlimited" || version.amountLimitType === "uncapped",
    bills: form.bills.filter((bill) => bill.rows.length > 0).map((bill) => ({
      name: text(bill.name),
      priceLabel: bill.pricingMode === "tax_exclusive" ? "不含税单价（元）" : "单价（元）",
      rows: bill.rows.map((item) => [
        text(item.itemName), text(item.specification), text(item.unit), item.quantity?.toString() ?? "",
        item.unitPrice?.toString() ?? "", displayAmount(item.taxInclusiveAmountCents, item.taxInclusiveAmountYuan?.toFixed(4))
      ])
    })),
    paymentText: text(form.paymentText),
    stages: form.paymentStages.map((stage) => ({
      name: text(stage.name),
      ratio: stage.ratioBps === null ? "" : `${stage.ratioBps / 100}%`,
      fixed: stage.fixedAmountCents === null ? "" : `${formatMoneyCents(stage.fixedAmountCents)}元`,
      trigger: text(stage.triggerEvent),
      dueDays: stage.dueDays,
      requiresInvoice: stage.requiresInvoice,
      original: text(stage.originalText)
    })),
    clauses,
    notes: first(fields.specialNotes, fields.specialAgreement, fields.specialTerms, fields.customClauses, fields.remarks)
  };
}

export function contractHtmlSourceFormSha256(form: ContractHtmlForm) {
  return form.simple
    ? computeSimpleSourceSha256(form.simple.form, form.simple.notionBill, form.simple.qualificationFiles)
    : hash(JSON.stringify(normalizedForm(form)));
}

export function renderContractHtmlTemplate(
  form: ContractHtmlForm,
  templateKey = recommendedContractHtmlTemplate(form),
  override?: ContractRichTemplateContent
) {
  const normalized = normalizedForm(form);
  const simple = form.simple?.form;
  if (simple) {
    const simpleUncapped = simple.contractTypeKey !== "change_supplement" && simple.amountNature === "uncapped";
    const cents = simple.amountYuan == null ? 0n : decimalToCentsBigInt(simple.amountYuan.toString());
    Object.assign(normalized, {
      name: simple.contractName, code: simple.contractNo, signDate: simple.signDate,
      change: undefined, notes: "", clauses: [], stages: [], uncapped: simpleUncapped,
      paymentText: simple.paymentTermsText,
      parties: [simple.partyA, simple.partyB].map(party => [[
        party.name, party.unifiedSocialCreditCode, party.legalRepresentative, party.authorizedAgentName,
        party.contactName, party.contactPhone, party.address, party.bankName, party.bankAccountNo,
        party.paymentBank, party.paymentAccount, "", "", party.bankAccountName
      ].map(text)]),
      scope: [
        ["履行地点", simple.deliveryLocation], ["开始日期", simple.startDate], ["结束日期", simple.endDate],
        ["质量标准", simple.qualityRequirement], ["结算约定", simple.settlementMethod], ["计价方式", simple.pricingMode]
      ].filter(([, value]) => value),
      amount: simpleUncapped || simple.amountYuan === null ? "" : displayAmount(cents),
      uppercase: simpleUncapped || simple.amountYuan === null ? "" : uppercaseAmount(cents)
    });
  }
  const template = override ?? builtInContractRichTemplate(templateKey);
  const title = simple ? simple.contractName || template.title : normalized.change || override ? template.title : normalized.name || template.title;
  const partyFields = [
    "单位名称", "统一社会信用代码", "法定代表人", "委托代理人", "联系人", "联系电话",
    "联系地址", "开户行", "银行账号", "实际收款开户行", "实际收款账号", "", "", "银行户名"
  ];
  const filledPartyValue = (value: string) => value && value !== "待填写";
  const parties = partyFields.map((label, index) => {
    if (!label) return "";
    const values = normalized.parties.map(group => group.map(party => party[index]).filter(filledPartyValue).join("\n"));
    return values.some(Boolean) ? row([label, ...values.map(value => value || "—")]) : "";
  }).join("");
  const isSimpleSupplement = Boolean(simple && simple.contractTypeKey === "change_supplement");
  const simpleChangeDirection = isSimpleSupplement && simple ? resolveSimpleChangeDirection(simple) ?? "unchanged" : undefined;
  const simpleChangeDirectionLabel =
    simpleChangeDirection === "increase" ? "增项" : simpleChangeDirection === "decrease" ? "减项" : simpleChangeDirection === "unchanged" ? "金额不变" : "";
  const simpleDeltaYuan = isSimpleSupplement && simple ? resolveSimpleChangeDeltaYuan(simple) : null;
  let simpleSupplementAmountHtml = "";
  if (isSimpleSupplement && simple) {
    const parts: string[] = [paragraph(`变更方向：${simpleChangeDirectionLabel}`)];
    if (simpleChangeDirection === "unchanged") {
      parts.push(paragraph("本次变更金额：人民币（小写）¥0.00元（本次补充协议不调整合同总金额）。"));
    } else if (normalized.amount) {
      const sign = simpleChangeDirection === "decrease" ? "-" : "+";
      parts.push(paragraph(
        `本次${simpleChangeDirectionLabel}金额（含税）：${sign}人民币（小写）¥${normalized.amount}元，（大写）${normalized.uppercase}。`
      ));
    } else {
      parts.push(paragraph(`本次${simpleChangeDirectionLabel}金额：待填写。`));
    }
    const orig = form.simple?.original;
    if (orig?.isUnlimited) {
      parts.push(paragraph("原合同当前有效金额：无固定总价。"));
    } else if (orig?.currentEffectiveAmountYuan) {
      const origDecimal = new Prisma.Decimal(orig.currentEffectiveAmountYuan);
      if (origDecimal.isFinite() && origDecimal.gte(0)) {
        const origCents = decimalToCentsBigInt(origDecimal);
        parts.push(paragraph(`原合同当前有效金额：人民币（小写）¥${displayAmount(origCents)}元。`));
        if (simpleDeltaYuan !== null) {
          const afterDecimal = origDecimal.add(new Prisma.Decimal(simpleDeltaYuan));
          if (afterDecimal.isFinite() && afterDecimal.gte(0)) {
            const afterCents = decimalToCentsBigInt(afterDecimal);
            parts.push(paragraph(
              `变更后合同金额：人民币（小写）¥${displayAmount(afterCents)}元，（大写）${uppercaseAmount(afterCents)}。`
            ));
          }
        }
      }
    }
    simpleSupplementAmountHtml = parts.join("");
  }
  const amount = normalized.uncapped
    ? simple?.advanceLimitYuan && simple.advanceLimitYuan > 0
      ? `无固定总价（按实结算；合同约定固定预付款上限：人民币（小写）¥${displayAmount(decimalToCentsBigInt(simple.advanceLimitYuan.toString()))}元）。`
      : "无固定总价（按实结算）。"
    : normalized.amount ? `${simple ? "合同总金额（含税）：" : normalized.pricing + "金额"}人民币（小写）¥${normalized.amount}元，（大写）${normalized.uppercase}。` : "合同金额待填写。";
  const bill = form.simple?.notionBill;
  const taxRates = bill ? notionBillTaxRates(bill) : [];
  const contractTaxRate = readBillTaxRate(simple?.taxRatePercent ?? normalized.taxRate);
  const taxRateText = taxRates.length ? taxRates.map(rate => `${rate}%`).join("、")
    : simple ? contractTaxRate === undefined ? "" : `${contractTaxRate}%` : normalized.taxRate;
  const rawInvoice = simple?.invoiceType ?? normalized.invoice;
  const invoice = rawInvoice === "none" ? "无票" : rawInvoice;
  const effectiveSimpleTaxRate = contractTaxRate !== undefined ? contractTaxRate : (invoice === "无票" ? 0 : undefined);
  const effectiveTaxRateText = taxRateText || (simple && effectiveSimpleTaxRate !== undefined ? `${effectiveSimpleTaxRate}%` : "");
  const breakdown = bill?.rows.some(({ cells }) => typeof cells.amountInclTax === "number")
    ? { amountExclTax: bill.totalAmountExclTaxYuan, taxAmount: bill.totalTaxAmountYuan }
    : simple && simple.amountYuan !== null && effectiveSimpleTaxRate !== undefined
      ? notionBillTaxBreakdown(simple.amountYuan, effectiveSimpleTaxRate) : undefined;
  const taxTerms = [
    breakdown && paragraph(`不含税金额：¥${formatNotionBillMoney(breakdown.amountExclTax)}元`),
    breakdown && paragraph(`税金：¥${formatNotionBillMoney(breakdown.taxAmount)}元`),
    (invoice || breakdown) && paragraph(`发票类型：${invoice || "—"}`),
    (effectiveTaxRateText || breakdown) && paragraph(`适用税率：${effectiveTaxRateText || "0%"}`)
  ].filter(Boolean).join("");
  const bills = form.simple ? renderNotionBill(form.simple.notionBill) : normalized.bills.map((bill) => `<h3>${e(bill.name)}</h3><table class="bill-table">
    ${header(["序号", "项目名称", "规格型号", "单位", "数量", bill.priceLabel, "含税金额（元）"])}
    <tbody>${bill.rows.map((item, index) => billRow([String(index + 1), ...item])).join("")}</tbody></table>`).join("");
  const stages = normalized.stages.length ? `<ol>${normalized.stages.map((stage) =>
    `<li>${paragraph([
      stage.name,
      stage.trigger ? `${stage.trigger}后${stage.dueDays}日内支付` : `付款期限：${stage.dueDays}日`,
      stage.ratio && `比例：${stage.ratio}`,
      stage.fixed && `金额：${stage.fixed}`,
      stage.requiresInvoice && "支付前应提供约定发票",
      stage.original
    ].filter(Boolean).join("。"))}</li>`).join("")}</ol>` : "";
  const headings = (sections: readonly (readonly [string, string])[]) => sections.map(([label, content], index) =>
    `<h3>${e(subHeading(label, index))}</h3>${paragraph(content)}`).join("");
  const signatures = ["甲方", "乙方"].map((label, index) => {
    const names = normalized.parties[index].map(party => party[0]).filter(filledPartyValue).join("、");
    const phones = normalized.parties[index].map(party => party[5]).filter(filledPartyValue).join("、");
    const addresses = normalized.parties[index].map(party => party[6]).filter(filledPartyValue).join("、");
    return `<td><p><strong>${label}盖章</strong></p><p>${e(names || "_______________")}</p><p>法定代表人或授权代表：________</p>${phones ? `<p>联系电话：${e(phones)}</p>` : "<p>联系电话：____________</p>"}${addresses ? `<p>联系地址：${e(addresses)}</p>` : "<p>联系地址：____________</p>"}<p>签署日期：____年__月__日</p></td>`;
  }).join("");
  let articleNo = 0;
  const nextArticle = (label: string) => {
    articleNo += 1;
    return `<h2>${e(articleHeading(articleNo, label))}</h2>`;
  };
  const hasSpecialSection = Boolean(normalized.clauses.length || normalized.notes || simple?.extraClausesText);
  const html = [
    `<h1 class="contract-title" style="text-align: center">${e(title)}</h1>`,
    `<p class="contract-meta">${normalized.change ? "原合同编号" : "合同编号"}：${shown(normalized.code)}<br>项目名称：${shown(normalized.projectName)}<br>签订日期：${shown(normalized.signDate)}</p>`,
    normalized.change ? paragraph(`原合同名称：${normalized.change.originalTitle}`) :
      normalized.name && normalized.name !== title ? paragraph(`合同名称：${normalized.name}`) : "",
    form.simple?.original ? paragraph(`原合同：${form.simple.original.name}（${form.simple.original.code}）`) : "",
    template.introduction ? paragraph(template.introduction) : "",
    parties ? `${nextArticle("合同双方")}<table class="info-table">${header(["项目", "甲方", "乙方"])}<tbody>${parties}</tbody></table>` : "",
    nextArticle(normalized.change ? "变更事项与价款" : "合同范围与价款"),
    normalized.change ? paragraph(`变更原因：${normalized.change.reason || "待填写"}`) : "",
    normalized.scope.length ? normalized.scope.map(([label, value]) => paragraph(`${label}：${value}`)).join("") : paragraph("双方按本合同及经双方确认的清单、附件约定履行。"),
    normalized.change && bills ? "<h3>调整后清单</h3>" : "",
    bills,
    normalized.change ? paragraph(`变更前金额：${normalized.change.before ?? "待核对"}`) : "",
    isSimpleSupplement ? simpleSupplementAmountHtml : paragraph(normalized.change ? `变更后金额：${amount}` : amount),
    taxTerms,
    nextArticle("付款约定"),
    normalized.paymentText ? paragraph(normalized.paymentText) : stages ? "" : paragraph("付款条件、期限及方式由双方填写确认。"),
    stages,
    nextArticle("履行与验收"),
    headings(template.clauses),
    hasSpecialSection ? nextArticle(simple?.extraClausesText && !normalized.clauses.length && !normalized.notes ? "特别约定及补充条款" : "特别约定") : "",
    normalized.clauses.map((clause) => paragraph(clause.label ? `${clause.label}：${clause.content}` : clause.content)).join(""),
    normalized.notes ? paragraph(normalized.notes) : "",
    simple?.extraClausesText ? simple.extraClausesText.split("\n").filter(line => line.trim()).map(paragraph).join("") : "",
    form.simple?.qualificationFiles?.length
      ? `${nextArticle("合同附件")}${form.simple.qualificationFiles.map((file, index) => paragraph(`附件${index + 1}：${stripFileExtension(file.originalName)}`)).join("")}`
      : "",
    "<h2>合同签署</h2>",
    template.signatureNote ? paragraph(template.signatureNote) : "",
    `<table class="signature-table"><tbody><tr>${signatures}</tr></tbody></table>`
  ].join("");
  return {
    templateKey, title, html,
    sourceFormSha256: form.simple
      ? computeSimpleSourceSha256(form.simple.form, form.simple.notionBill, form.simple.qualificationFiles)
      : hash(JSON.stringify(normalized))
  };
}

const BOQ_HEADER_LABELS: Partial<Record<string, string>> = {
  spec: "规格<br>型号",
  taxRate: "税率",
  unitPriceExclTax: "不含税<br>单价（元）",
  unitPriceInclTax: "含税<br>单价（元）",
  amountExclTax: "不含税<br>合价（元）",
  taxAmount: "税金<br>（元）",
  amountInclTax: "含税<br>合价（元）"
};
const BOQ_MONEY_KEYS = new Set(["unitPriceExclTax", "unitPriceInclTax", "amountExclTax", "taxAmount", "amountInclTax"]);
const BOQ_NUM_KEYS = new Set(["quantity", "unitPriceExclTax", "unitPriceInclTax", "amountExclTax", "taxAmount", "amountInclTax"]);
const BOQ_CENTER_KEYS = new Set(["unit", "taxRate"]);

function renderNotionBill(bill: NotionBillDocument) {
  if (!bill.rows.length) return "";
  const thead = `<thead><tr>${bill.columns.map(column => {
    const label = column.systemKey && BOQ_HEADER_LABELS[column.systemKey];
    return `<th><p>${label ?? e(column.name)}</p></th>`;
  }).join("")}</tr></thead>`;
  const body = bill.rows.map(item => `<tr>${bill.columns.map(column => {
    const raw = item.cells[column.id];
    const formatted = column.systemKey && BOQ_MONEY_KEYS.has(column.systemKey) && typeof raw === "number" && Number.isFinite(raw)
      ? formatNotionBillMoney(raw)
      : formatNotionBillCell(column, raw);
    const cls = column.systemKey && BOQ_NUM_KEYS.has(column.systemKey)
      ? ' class="num-col"'
      : column.systemKey && BOQ_CENTER_KEYS.has(column.systemKey)
        ? ' class="center-col"'
        : "";
    return `<td${cls}><p${cls}>${e(formatted)}</p></td>`;
  }).join("")}</tr>`).join("");
  const total = bill.columns.map(({ systemKey }) => {
    if (systemKey === "name") return '<td class="center-col"><p class="center-col"><strong>合计</strong></p></td>';
    const key = systemKey && notionBillTotalFields[systemKey];
    return key
      ? `<td class="num-col"><p class="num-col"><strong>${formatNotionBillMoney(bill[key])}</strong></p></td>`
      : "<td><p></p></td>";
  }).join("");
  return `<h3>合同清单</h3><table class="bill-table notion-bill-table">${thead}
    <tbody>${body}</tbody><tfoot><tr>${total}</tr></tfoot></table>`;
}
