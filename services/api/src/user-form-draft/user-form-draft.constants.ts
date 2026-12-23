export const USER_FORM_DRAFT_FORM_KEYS = [
  "fund_cash_return",
  "fund_advance",
  "non_operating_income",
  "offline_paid_backfill",
  "payment_request",
  "project_fund_plan",
  "temporary_contract_advance",
  "company_pool_receipt",
  "principal_repayment_backfill",
  "bank_fee",
  "contract_legacy_debt_offset",
  "outbound_loan",
  "outbound_loan_repayment",
  "outbound_loan_backfill",
  "loan_bilateral_offset"
] as const;

export type UserFormDraftFormKey = (typeof USER_FORM_DRAFT_FORM_KEYS)[number];

export interface UserFormDraftFormMeta {
  readonly formKey: UserFormDraftFormKey;
  readonly label: string;
  readonly buildTargetPath: (draftId: string) => string;
}

export const USER_FORM_DRAFT_FORM_META: Readonly<
  Record<UserFormDraftFormKey, UserFormDraftFormMeta>
> = Object.freeze({
  fund_cash_return: {
    formKey: "fund_cash_return",
    label: "项目现金回流草稿",
    buildTargetPath: (draftId) =>
      `/资金账户/项目现金回流/新建?draftId=${encodeURIComponent(draftId)}`
  },
  fund_advance: {
    formKey: "fund_advance",
    label: "垫资与借款草稿",
    buildTargetPath: (draftId) =>
      `/资金账户/垫资借款/新建?draftId=${encodeURIComponent(draftId)}`
  },
  non_operating_income: {
    formKey: "non_operating_income",
    label: "营业外收入草稿",
    buildTargetPath: (draftId) =>
      `/资金账户/营业外收入/新建?draftId=${encodeURIComponent(draftId)}`
  },
  offline_paid_backfill: {
    formKey: "offline_paid_backfill",
    label: "线下已付补录草稿",
    buildTargetPath: (draftId) =>
      `/线下已付补录/新建?draftId=${encodeURIComponent(draftId)}`
  },
  payment_request: {
    formKey: "payment_request",
    label: "付款申请草稿",
    buildTargetPath: (draftId) =>
      `/付款工作台?draftId=${encodeURIComponent(draftId)}`
  },
  project_fund_plan: {
    formKey: "project_fund_plan",
    label: "项目资金计划草稿",
    buildTargetPath: (draftId) =>
      `/项目资金计划/新建?draftId=${encodeURIComponent(draftId)}`
  },
  temporary_contract_advance: {
    formKey: "temporary_contract_advance",
    label: "待补合同暂付款草稿",
    buildTargetPath: (draftId) =>
      `/待补合同暂付款?draftId=${encodeURIComponent(draftId)}`
  },
  company_pool_receipt: {
    formKey: "company_pool_receipt",
    label: "统筹资金入账草稿",
    buildTargetPath: (draftId) =>
      `/资金账户/统筹资金入账/新建?draftId=${encodeURIComponent(draftId)}`
  },
  principal_repayment_backfill: {
    formKey: "principal_repayment_backfill",
    label: "已归还本金补录草稿",
    buildTargetPath: (draftId) =>
      `/资金账户/已归还本金补录/新建?draftId=${encodeURIComponent(draftId)}`
  },
  bank_fee: {
    formKey: "bank_fee",
    label: "银行扣费草稿",
    buildTargetPath: (draftId) =>
      `/资金账户/银行扣费/新建?draftId=${encodeURIComponent(draftId)}`
  },
  contract_legacy_debt_offset: {
    formKey: "contract_legacy_debt_offset",
    label: "老项目旧欠抵扣草稿",
    buildTargetPath: (draftId) =>
      `/合同管理/老项目旧欠抵扣/新建?draftId=${encodeURIComponent(draftId)}`
  },
  outbound_loan: {
    formKey: "outbound_loan",
    label: "对外出借草稿",
    buildTargetPath: (draftId) =>
      `/借款总台账/对外出借/新建?draftId=${encodeURIComponent(draftId)}`
  },
  outbound_loan_repayment: {
    formKey: "outbound_loan_repayment",
    label: "收回本金草稿",
    buildTargetPath: (draftId) =>
      `/借款总台账/收回本金/新建?draftId=${encodeURIComponent(draftId)}`
  },
  outbound_loan_backfill: {
    formKey: "outbound_loan_backfill",
    label: "补录已出借草稿",
    buildTargetPath: (draftId) =>
      `/借款总台账/补录已出借/新建?draftId=${encodeURIComponent(draftId)}`
  },
  loan_bilateral_offset: {
    formKey: "loan_bilateral_offset",
    label: "双向互抵草稿",
    buildTargetPath: (draftId) =>
      `/借款总台账/双向互抵/新建?draftId=${encodeURIComponent(draftId)}`
  }
});

export const USER_FORM_DRAFT_MAX_PER_USER = 100;
export const USER_FORM_DRAFT_MAX_ATTACHMENTS = 50;
export const USER_FORM_DRAFT_MAX_PAYLOAD_BYTES = 512 * 1024;
export const USER_FORM_DRAFT_REVISION_CONFLICT_CODE =
  "USER_FORM_DRAFT_REVISION_CONFLICT";
export const USER_FORM_DRAFT_REVISION_CONFLICT_MESSAGE =
  "该草稿已在其他页面更新，请刷新加载最新草稿或确认覆盖。";

export const USER_FORM_DRAFT_SLOT_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/u;

export function isSupportedUserFormDraftFormKey(
  value: unknown
): value is UserFormDraftFormKey {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(USER_FORM_DRAFT_FORM_META, value)
  );
}

export function getUserFormDraftFormMeta(
  formKey: string
): UserFormDraftFormMeta | null {
  if (!isSupportedUserFormDraftFormKey(formKey)) {
    return null;
  }
  return USER_FORM_DRAFT_FORM_META[formKey];
}
