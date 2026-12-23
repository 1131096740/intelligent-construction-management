import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateNested
} from "class-validator";

export class AffiliateClearingAuthorityCommandDto {
  @IsString({ message: "幂等键必须是文字" })
  @IsNotEmpty({ message: "幂等键不能为空" })
  idempotencyKey!: string;

  @IsInt({ message: "期望修订版本号必须是整数" })
  @Min(0, { message: "期望修订版本号不能小于 0" })
  expectedRevision!: number;

  @IsOptional()
  @IsString({ message: "委托人编号必须是文字" })
  delegatorUserId?: string;
}

export class CreateAssignedWageAuthorityLineDto {
  @IsString({ message: "工资来源选择标识必须是文字" })
  @IsNotEmpty({ message: "工资来源选择标识不能为空" })
  selectionRef!: string;

  @IsString({ message: "工资月份必须是文字" })
  @IsNotEmpty({ message: "工资月份不能为空" })
  wageMonth!: string;

  @IsString({ message: "工资金额必须是文字" })
  @IsNotEmpty({ message: "工资金额不能为空" })
  amountCents!: string;

  @IsIn(["CONFIRMED_AMOUNT", "EXPLICIT_TYPED_PRORATION"], {
    message: "工资金额口径不受支持"
  })
  amountMode!: "CONFIRMED_AMOUNT" | "EXPLICIT_TYPED_PRORATION";

  @IsInt({ message: "金额规则版本必须是整数" })
  amountRuleVersion!: number;

  @IsIn(["NOT_APPLICABLE", "EXPLICIT_TYPED_RULE"], {
    message: "月中折算口径不受支持"
  })
  midMonthPolicy!: "NOT_APPLICABLE" | "EXPLICIT_TYPED_RULE";

  @IsString({ message: "证据定位信息必须是文字" })
  @IsNotEmpty({ message: "证据定位信息不能为空" })
  evidenceCoordinate!: string;
}

export class CreateGuaranteeObligationVersionDto {
  @IsString({ message: "保证金来源选择标识必须是文字" })
  @IsNotEmpty({ message: "保证金来源选择标识不能为空" })
  selectionRef!: string;

  @IsString({ message: "保证金基数必须是文字" })
  @IsNotEmpty({ message: "保证金基数不能为空" })
  baseAmountCents!: string;

  @IsIn(["FIXED_AMOUNT", "RATE_BPS"], {
    message: "保证金计算方式不受支持"
  })
  calculationMode!: "FIXED_AMOUNT" | "RATE_BPS";

  @IsOptional()
  @IsString({ message: "固定保证金金额必须是文字" })
  fixedAmountCents?: string;

  @IsOptional()
  @IsInt({ message: "保证金比例基点必须是整数" })
  rateBps?: number;

  @IsString({ message: "保证金退还条件必须是文字" })
  @IsNotEmpty({ message: "保证金退还条件不能为空" })
  returnCondition!: string;

  @IsOptional()
  @IsString({ message: "证据定位信息必须是文字" })
  evidenceCoordinate?: string;
}

export class CreateAffiliateClearingAuthorityDto extends AffiliateClearingAuthorityCommandDto {
  @IsString({ message: "挂靠协议选择标识必须是文字" })
  @IsNotEmpty({ message: "挂靠协议选择标识不能为空" })
  contractSelectionRef!: string;

  @IsString({ message: "权威版本生效日必须是文字" })
  @IsNotEmpty({ message: "权威版本生效日不能为空" })
  effectiveFrom!: string;

  @IsOptional()
  @IsString({ message: "权威版本失效日必须是文字" })
  effectiveTo?: string;

  @IsString({ message: "证据文件编号必须是文字" })
  @IsNotEmpty({ message: "证据文件编号不能为空" })
  evidenceRef!: string;

  @IsArray({ message: "工资行必须是数组" })
  @ArrayMaxSize(500, { message: "单次权威版本最多包含 500 条工资行" })
  @ValidateNested({ each: true })
  @Type(() => CreateAssignedWageAuthorityLineDto)
  wageLines!: CreateAssignedWageAuthorityLineDto[];

  @IsArray({ message: "保证金义务必须是数组" })
  @ArrayMaxSize(100, { message: "单次权威版本最多包含 100 项保证金义务" })
  @ValidateNested({ each: true })
  @Type(() => CreateGuaranteeObligationVersionDto)
  guaranteeObligations!: CreateGuaranteeObligationVersionDto[];
}

export class AuthorityLifecycleDto extends AffiliateClearingAuthorityCommandDto {
  @IsOptional()
  @IsString({ message: "操作说明必须是文字" })
  reason?: string;
}

export class WithdrawAffiliateClearingAuthorityDto {
  @IsOptional()
  @IsString({ message: "幂等键必须是文字" })
  idempotencyKey?: string;

  @IsOptional()
  @IsInt({ message: "期望修订版本号必须是整数" })
  @Min(0, { message: "期望修订版本号不能小于 0" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "委托人编号必须是文字" })
  delegatorUserId?: string;

  @IsOptional()
  @IsString({ message: "撤回原因必须是文字" })
  reason?: string;
}

export class AuthorityClearingCaseSelectionDto extends AffiliateClearingAuthorityCommandDto {
  @IsString({ message: "清分来源选择标识必须是文字" })
  @IsNotEmpty({ message: "清分来源选择标识不能为空" })
  selectionRef!: string;

  @IsOptional()
  @IsString({ message: "本次保证金申请金额必须是文字" })
  guaranteeTrancheAmountCents?: string;
}
