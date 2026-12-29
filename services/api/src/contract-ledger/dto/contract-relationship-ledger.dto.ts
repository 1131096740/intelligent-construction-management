import { IsIn, IsOptional, IsString, MaxLength, ValidateIf } from "class-validator";
import {
  CONTRACT_RELATIONSHIP_LABELS,
  type ContractLedgerSection,
  type ContractRelationship,
  type ContractRelationshipLedgerSourceMode
} from "@jiangkong/shared-domain";

const LEDGER_SECTIONS = ["contracts", "settlements", "payments", "receipts"] as const;
const LEDGER_RELATIONSHIPS = Object.keys(CONTRACT_RELATIONSHIP_LABELS) as ContractRelationship[];
const LEDGER_SOURCE_MODES = [
  "approved_new_contract",
  "post_sign_record",
  "legacy_takeover",
  "signed_settlement",
  "legacy_system_settlement",
  "company_execution",
  "affiliate_payment",
  "proxy_execution",
  "temp_advance_conversion"
] as const;

export class ContractRelationshipLedgerQueryDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文字" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;

  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(LEDGER_SECTIONS, { message: "台账种类不正确" })
  section?: ContractLedgerSection;

  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(LEDGER_RELATIONSHIPS, { message: "合同分类不正确" })
  relationship?: ContractRelationship;

  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== "")
  @IsIn(LEDGER_SOURCE_MODES, { message: "入账来源筛选参数不正确" })
  sourceMode?: ContractRelationshipLedgerSourceMode;

  @IsOptional()
  @IsString({ message: "公司主体标识必须是文字" })
  @MaxLength(128, { message: "公司主体标识超出长度限制" })
  companyEntityId?: string;

  @IsOptional()
  @IsString({ message: "关键词必须是文字" })
  @MaxLength(200, { message: "关键词最多两百字" })
  keyword?: string;

  @IsOptional()
  @IsString({ message: "开始日期格式不正确" })
  @MaxLength(32, { message: "开始日期格式不正确" })
  dateFrom?: string;

  @IsOptional()
  @IsString({ message: "结束日期格式不正确" })
  @MaxLength(32, { message: "结束日期格式不正确" })
  dateTo?: string;

  @IsOptional()
  @IsString({ message: "排序参数必须是文字" })
  @MaxLength(64, { message: "排序参数超出长度限制" })
  sort?: string;

  @IsOptional()
  @IsString({ message: "统计基准日格式不正确" })
  @MaxLength(32, { message: "统计基准日格式不正确" })
  asOf?: string;
}
