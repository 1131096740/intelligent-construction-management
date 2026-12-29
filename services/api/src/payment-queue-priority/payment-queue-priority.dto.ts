import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

export const PAYMENT_QUEUE_PRIORITY_BUSINESS_TYPES = [
  "payment_request",
  "expense_claim",
  "spot_procurement_payment",
  "temporary_contract_advance",
  "company_transfer",
  "registered_principal_return",
  "outbound_loan"
] as const;

export type PaymentQueuePriorityBusinessType =
  (typeof PAYMENT_QUEUE_PRIORITY_BUSINESS_TYPES)[number];

export const PAYMENT_QUEUE_PRIORITIES = [
  "urgent",
  "normal",
  "deferred"
] as const;

export type PaymentQueuePriorityLevel =
  (typeof PAYMENT_QUEUE_PRIORITIES)[number];

export class SetPaymentQueuePriorityDto {
  @IsIn(PAYMENT_QUEUE_PRIORITY_BUSINESS_TYPES, {
    message: "不支持为该业务类型设置待付款优先级"
  })
  businessType!: PaymentQueuePriorityBusinessType;

  @IsString({ message: "业务单据标识必须是文字" })
  @MaxLength(128, { message: "业务单据标识超出长度限制" })
  businessId!: string;

  @IsIn(PAYMENT_QUEUE_PRIORITIES, {
    message: "待付款优先级仅支持优先付（urgent）、正常（normal）或可暂缓（deferred）"
  })
  priority!: PaymentQueuePriorityLevel;

  @IsOptional()
  @IsString({ message: "优先级备注必须是文字" })
  @MaxLength(200, { message: "优先级备注最多两百字" })
  note?: string | null;
}

export class QueryPaymentQueuePriorityCapabilityDto {
  @IsIn(PAYMENT_QUEUE_PRIORITY_BUSINESS_TYPES, {
    message: "不支持查询该业务类型的待付款优先级权限"
  })
  businessType!: PaymentQueuePriorityBusinessType;

  @IsString({ message: "业务单据标识必须是文字" })
  @MaxLength(128, { message: "业务单据标识超出长度限制" })
  businessId!: string;
}
