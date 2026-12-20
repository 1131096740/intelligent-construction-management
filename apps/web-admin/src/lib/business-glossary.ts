export interface BusinessGlossaryEntry {
  key: string;
  label: string;
  description: string;
  aliases?: readonly string[];
}

export const BUSINESS_GLOSSARY = {
  含税合同额: {
    key: "含税合同额",
    label: "含税合同额",
    description:
      "合同约定并含增值税的总金额，作为下游签约控制、结算核对与预付比例校验的基准口径。",
    aliases: ["合同总额", "有效合同额"]
  },
  结算审定价: {
    key: "结算审定价",
    label: "结算审定价",
    description:
      "经合同双方确认并完成归档生效的本期或累计结算金额，后续付款申请以此作为应付上限依据。",
    aliases: ["审定结算额", "结算金额"]
  },
  应付未付: {
    key: "应付未付",
    label: "应付未付",
    description:
      "已生效结算金额减去已实际支付金额后的尚未支付余额；审批中与已批待付均包含在应付未付内部，不重复相加。",
    aliases: ["未付余额", "应付未付余额"]
  },
  已批待付: {
    key: "已批待付",
    label: "已批待付",
    description:
      "付款申请已走完最终审批、尚未完成全部出纳实付登记的金额；审批通过不等于已经出款。",
    aliases: ["已批待付款", "待出纳实付"]
  },
  实付净额: {
    key: "实付净额",
    label: "实付净额",
    description:
      "出纳已完成实际出款并上传银行回单/凭证、扣除退款或冲正后的累计净支付金额。",
    aliases: ["已实付", "实付金额"]
  },
  归档生效: {
    key: "归档生效",
    label: "归档生效",
    description:
      "合同或结算在审批通过并完成双方签章后，上传签章原件并由合同主管确认归档后才正式生效；未归档生效前不能发起下游结算或付款。",
    aliases: ["双签归档生效", "归档确认"]
  },
  清分授权: {
    key: "清分授权",
    label: "清分授权",
    description:
      "在外部施工企业项目中，按项目收款、税费与必要费用留存规则对施工企业扣款对账与资金放行的核算机制；我方自营总包项目无外部施工企业，无需办理清分。",
    aliases: ["清分", "清分分配", "施工企业扣款对账"]
  },
  经营净现金流: {
    key: "经营净现金流",
    label: "经营净现金流",
    description:
      "项目实际到账收款减去实际对外支付及费用支出后的净资金结余，用于判断项目当前真实可用现金。",
    aliases: ["项目净现金流", "可用资金余额"]
  },
  "暂估/待票": {
    key: "暂估/待票",
    label: "暂估/待票",
    description:
      "已经发生结算或实际付款、但供应商尚未补齐对应增值税发票的在途成本与待收票金额，需持续跟踪补票。",
    aliases: ["待补发票", "暂估成本"]
  },
  累计生效结算: {
    key: "累计生效结算",
    label: "累计生效结算",
    description:
      "同一合同下所有已完成归档生效的各期结算金额合计，不包含仍在草稿或审批中的未生效结算。",
    aliases: ["生效结算额", "累计结算"]
  },
  在途占用: {
    key: "在途占用",
    label: "在途占用",
    description:
      "已提交且正在审批中的付款申请所预占的可付额度，防止多笔申请同时超额申报。",
    aliases: ["审批中占用"]
  },
  批后剩余可付: {
    key: "批后剩余可付",
    label: "批后剩余可付",
    description:
      "假设本次付款申请审批通过后，该合同或结算剩余还可继续申请付款的余额，帮助审批人快速判断是否超付。",
    aliases: ["本次批后剩余"]
  },
  可付余额: {
    key: "可付余额",
    label: "可付余额",
    description:
      "基于生效结算额、合同付款比例条款扣除已实付及在途审批占用后，当前允许继续申报付款的额度。",
    aliases: ["结算可付额", "当前可付额度"]
  },
  业主主合同与下游签约对照: {
    key: "业主主合同与下游签约对照",
    label: "业主主合同与下游签约对照",
    description:
      "项目业主总包主合同金额（含外部施工企业总包及我方自营总包）与全部下游分包/采购签约总额的对照口径，用于及时发现下游超额签约风险。",
    aliases: ["主合同与下游签约对照", "业主合同与下游签约对照"]
  },
  必要费用准备: {
    key: "必要费用准备",
    label: "必要费用准备",
    description:
      "在项目清分或对外拨款前，按规则优先预留的税费、质保、管理费等刚性必要支出准备金。",
    aliases: ["刚性费用预留", "收尾与质保预留金"]
  },
  垫资本金: {
    key: "垫资本金",
    label: "垫资本金",
    description:
      "项目前期收款尚未到位时，由公司自有资金先行垫付投入项目的本金，待项目回款后按规程审批归还。",
    aliases: ["公司垫资"]
  },
  背靠背条款: {
    key: "背靠背条款",
    label: "背靠背条款",
    description:
      "约定以业主回款进度或比例作为下游付款前提的合同付款条件，审批付款时需同步核对业主到账情况。",
    aliases: ["以收定支条款"]
  },
  暂付款: {
    key: "暂付款",
    label: "暂付款",
    description:
      "因紧急施工或采购需要、在正式合同尚未签完归档前经特批支付的过渡款项，事后必须补签合同并核销。",
    aliases: ["待补合同暂付款"]
  },
  表外对上合同: {
    key: "表外对上合同",
    label: "表外对上合同",
    description:
      "仅适用于外部施工企业项目：表外合同指施工企业直接与下游签订的合同，对上合同指施工企业与我方参与公司之间的内部往来合同（合并统计时不计入下游成本）；我方自营总包项目仅办理表内合同与业主主合同。",
    aliases: ["表外合同", "对上合同"]
  },
  并签: {
    key: "并签",
    label: "并签",
    description:
      "同一审批轮次内多个岗位并行独立审查签批，所有职责均通过后本轮通过；若任一岗位退回则需修改重提并全员重签。",
    aliases: ["七职责并签", "并行审批"]
  },
  委托代办: {
    key: "委托代办",
    label: "委托代办",
    description:
      "审批人在出差或请假期间按授权委托他人代为办理指定审批任务，系统会同时留痕原审批人与受托办理人。",
    aliases: ["审批委托"]
  },
  银行流水认领: {
    key: "银行流水认领",
    label: "银行流水认领",
    description:
      "对公司银行账户实际收付款流水进行业务归属认领与分类核对，确保资金流水与项目、合同及台账一致。",
    aliases: ["资金执行案件"]
  },
  争议冻结资金: {
    key: "争议冻结资金",
    label: "争议冻结资金",
    description:
      "因项目结算争议、司法保全或暂缓支付原因冻结留存的专项资金，争议解除前不得随意挪用或放行。",
    aliases: ["一般争议资金"]
  }
} as const satisfies Record<string, BusinessGlossaryEntry>;

export type BusinessGlossaryKey = keyof typeof BUSINESS_GLOSSARY;

const aliasIndex = new Map<string, BusinessGlossaryEntry>();
for (const entry of Object.values(BUSINESS_GLOSSARY)) {
  aliasIndex.set(entry.key, entry);
  aliasIndex.set(entry.label, entry);
  if ("aliases" in entry && Array.isArray(entry.aliases)) {
    for (const alias of entry.aliases) {
      aliasIndex.set(alias, entry);
    }
  }
}

export function getBusinessGlossaryEntry(
  term: string | null | undefined
): BusinessGlossaryEntry | null {
  const normalized = term?.trim();
  if (!normalized) return null;
  return aliasIndex.get(normalized) ?? null;
}

export function listBusinessGlossaryTerms(): BusinessGlossaryEntry[] {
  return Object.values(BUSINESS_GLOSSARY);
}
