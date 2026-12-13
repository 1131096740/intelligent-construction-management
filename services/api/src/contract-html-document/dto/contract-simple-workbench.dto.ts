import type { NotionBillColumnType, NotionBillSystemKey } from "@jiangkong/shared-domain";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested
} from "class-validator";
import {
  IsObjectOrArray,
  IsStringOrNumber
} from "../../validation/dto-input-helpers";

export class SimpleContractPartyDto {
  @IsOptional()
  @IsString({ message: "企业主体标识必须是文本" })
  @MaxLength(128, { message: "企业主体标识超出长度限制" })
  companyId?: string | null;

  @IsOptional()
  @IsString({ message: "签约方名称必须是文本" })
  @MaxLength(300, { message: "签约方名称超出长度限制" })
  name?: string;

  @IsOptional()
  @IsString({ message: "统一社会信用代码必须是文本" })
  @MaxLength(100, { message: "统一社会信用代码超出长度限制" })
  unifiedSocialCreditCode?: string;

  @IsOptional()
  @IsString({ message: "法定代表人必须是文本" })
  @MaxLength(128, { message: "法定代表人超出长度限制" })
  legalRepresentative?: string;

  @IsOptional()
  @IsString({ message: "委托代理人必须是文本" })
  @MaxLength(128, { message: "委托代理人超出长度限制" })
  authorizedAgentName?: string;

  @IsOptional()
  @IsString({ message: "地址必须是文本" })
  @MaxLength(300, { message: "地址超出长度限制" })
  address?: string;

  @IsOptional()
  @IsString({ message: "收款银行必须是文本" })
  @MaxLength(200, { message: "收款银行超出长度限制" })
  paymentBank?: string;

  @IsOptional()
  @IsString({ message: "收款账号必须是文本" })
  @MaxLength(128, { message: "收款账号超出长度限制" })
  paymentAccount?: string;

  @IsOptional()
  @IsString({ message: "联系人姓名必须是文本" })
  @MaxLength(128, { message: "联系人姓名超出长度限制" })
  contactName?: string;

  @IsOptional()
  @IsString({ message: "联系电话必须是文本" })
  @MaxLength(64, { message: "联系电话超出长度限制" })
  contactPhone?: string;

  @IsOptional()
  @IsString({ message: "开户银行必须是文本" })
  @MaxLength(200, { message: "开户银行超出长度限制" })
  bankName?: string;

  @IsOptional()
  @IsString({ message: "银行户名必须是文本" })
  @MaxLength(200, { message: "银行户名超出长度限制" })
  bankAccountName?: string;

  @IsOptional()
  @IsString({ message: "银行账号必须是文本" })
  @MaxLength(128, { message: "银行账号超出长度限制" })
  bankAccountNo?: string;
}

export class NotionBillColumnDto {
  @IsOptional()
  @IsString({ message: "清单列标识必须是文本" })
  @MaxLength(128, { message: "清单列标识超出长度限制" })
  id?: string;

  @IsOptional()
  @IsString({ message: "清单列名称必须是文本" })
  @MaxLength(200, { message: "清单列名称超出长度限制" })
  name?: string;

  @IsOptional()
  @IsIn(["text", "number", "select", "multi_select"], {
    message: "清单列类型不正确"
  })
  type?: NotionBillColumnType;

  @IsOptional()
  @IsArray({ message: "清单列选项必须是数组" })
  @ArrayMaxSize(200, { message: "清单列选项不能超过二百项" })
  @IsString({ each: true, message: "清单列选项必须是文本" })
  options?: string[];

  @IsOptional()
  @IsNumber({}, { message: "清单列宽度必须是数字" })
  width?: number;

  @IsOptional()
  @IsBoolean({ message: "清单列锁定标志必须是布尔值" })
  locked?: boolean;

  @IsOptional()
  @IsString({ message: "清单系统列标识必须是文本" })
  @MaxLength(64, { message: "清单系统列标识超出长度限制" })
  systemKey?: NotionBillSystemKey;
}

export class NotionBillRowDto {
  @IsOptional()
  @IsString({ message: "清单行标识必须是文本" })
  @MaxLength(128, { message: "清单行标识超出长度限制" })
  id?: string;

  @IsOptional()
  @IsObject({ message: "清单行单元格数据必须是对象" })
  cells?: Record<string, string | number | string[]>;

  @IsOptional()
  @IsBoolean({ message: "是否手动金额必须是布尔值" })
  amountManual?: boolean;

  @IsOptional()
  @IsIn(["incl", "excl"], { message: "单价输入口径只能为含税或不含税" })
  priceInputMode?: "incl" | "excl";
}

export class NotionBillDto {
  @IsOptional()
  @IsInt({ message: "清单版本号必须是整数" })
  version?: number;

  @IsOptional()
  @IsArray({ message: "清单列定义必须是数组" })
  @ArrayMaxSize(100, { message: "清单列数量超出限制" })
  @ValidateNested({ each: true })
  @Type(() => NotionBillColumnDto)
  columns?: NotionBillColumnDto[];

  @IsOptional()
  @IsArray({ message: "清单明细行必须是数组" })
  @ArrayMaxSize(2000, { message: "清单明细行数量超出限制" })
  @ValidateNested({ each: true })
  @Type(() => NotionBillRowDto)
  rows?: NotionBillRowDto[];

  @IsOptional()
  @IsStringOrNumber({ message: "不含税合计金额格式不正确" })
  totalAmountExclTaxYuan?: number | string;

  @IsOptional()
  @IsStringOrNumber({ message: "税额合计格式不正确" })
  totalTaxAmountYuan?: number | string;

  @IsOptional()
  @IsStringOrNumber({ message: "含税合计金额格式不正确" })
  totalAmountInclTaxYuan?: number | string;

  @IsOptional()
  @IsStringOrNumber({ message: "清单总金额格式不正确" })
  totalAmountYuan?: number | string;
}

export class SimpleContractFormDto {
  @IsOptional()
  @IsString({ message: "合同名称必须是文本" })
  @MaxLength(300, { message: "合同名称超出长度限制" })
  contractName?: string;

  @IsOptional()
  @IsString({ message: "合同编号必须是文本" })
  @MaxLength(128, { message: "合同编号超出长度限制" })
  contractNo?: string;

  @IsOptional()
  @IsString({ message: "合同业务类型必须是文本" })
  @MaxLength(64, { message: "合同业务类型超出长度限制" })
  contractTypeKey?: string;

  @IsOptional()
  @IsString({ message: "合同关系分类必须是文本" })
  @MaxLength(64, { message: "合同关系分类超出长度限制" })
  contractRelationship?: string;

  @IsOptional()
  @IsString({ message: "金额性质必须是文本" })
  @MaxLength(32, { message: "金额性质超出长度限制" })
  amountNature?: string;

  @IsOptional()
  @IsStringOrNumber({ message: "预估暂定限额格式不正确" })
  advanceLimitYuan?: number | string | null;

  @IsOptional()
  @IsString({ message: "变更方向必须是文本" })
  @MaxLength(32, { message: "变更方向超出长度限制" })
  changeDirection?: string;

  @IsOptional()
  @IsString({ message: "变更差额文本必须是文本" })
  @MaxLength(64, { message: "变更差额文本超出长度限制" })
  changeAmountDeltaYuan?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => SimpleContractPartyDto)
  partyA?: SimpleContractPartyDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => SimpleContractPartyDto)
  partyB?: SimpleContractPartyDto;

  @IsOptional()
  @IsStringOrNumber({ message: "合同金额格式不正确" })
  amountYuan?: number | string | null;

  @IsOptional()
  @IsStringOrNumber({ message: "税率格式不正确" })
  taxRatePercent?: string | number;

  @IsOptional()
  @IsString({ message: "发票类型必须是文本" })
  @MaxLength(64, { message: "发票类型超出长度限制" })
  invoiceType?: string;

  @IsOptional()
  @IsString({ message: "计价方式必须是文本" })
  @MaxLength(64, { message: "计价方式超出长度限制" })
  pricingMode?: string;

  @IsOptional()
  @IsString({ message: "签订日期必须是文本" })
  @MaxLength(64, { message: "签订日期超出长度限制" })
  signDate?: string;

  @IsOptional()
  @IsString({ message: "开始日期必须是文本" })
  @MaxLength(64, { message: "开始日期超出长度限制" })
  startDate?: string;

  @IsOptional()
  @IsString({ message: "结束日期必须是文本" })
  @MaxLength(64, { message: "结束日期超出长度限制" })
  endDate?: string;

  @IsOptional()
  @IsString({ message: "交货或施工地点必须是文本" })
  @MaxLength(500, { message: "交货或施工地点超出长度限制" })
  deliveryLocation?: string;

  @IsOptional()
  @IsString({ message: "质量要求必须是文本" })
  @MaxLength(2000, { message: "质量要求超出长度限制" })
  qualityRequirement?: string;

  @IsOptional()
  @IsString({ message: "结算方式必须是文本" })
  @MaxLength(500, { message: "结算方式超出长度限制" })
  settlementMethod?: string;

  @IsOptional()
  @IsString({ message: "付款条款必须是文本" })
  @MaxLength(5000, { message: "付款条款超出长度限制" })
  paymentTermsText?: string;

  @IsOptional()
  @IsString({ message: "补充条款必须是文本" })
  @MaxLength(20000, { message: "补充条款超出长度限制" })
  extraClausesText?: string;
}

export class SimpleContractMutationBaseDto extends SimpleContractFormDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => SimpleContractFormDto)
  form?: SimpleContractFormDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => NotionBillDto)
  notionBill?: NotionBillDto;

  @IsOptional()
  @IsObjectOrArray({ message: "合同签约方结构必须是对象或数组" })
  parties?: SimpleContractPartyDto[] | Record<string, unknown>;

  @IsOptional()
  @IsObject({ message: "我方签约单位选择信息必须是对象" })
  companySelection?: Record<string, unknown>;
}

export class CreateSimpleContractWorkbenchDto extends SimpleContractMutationBaseDto {
  @IsString({ message: "请选择所属项目" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId!: string;

  @IsOptional()
  @IsString({ message: "原合同标识必须是文本" })
  @MaxLength(128, { message: "原合同标识超出长度限制" })
  originalContractId?: string;
}

export class SaveSimpleContractWorkbenchDto extends SimpleContractMutationBaseDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文本" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;
}

export class ExportSimpleBillDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => NotionBillDto)
  notionBill?: NotionBillDto;

  @IsOptional()
  @IsString({ message: "合同名称必须是文本" })
  @MaxLength(300, { message: "合同名称超出长度限制" })
  contractName?: string;
}
