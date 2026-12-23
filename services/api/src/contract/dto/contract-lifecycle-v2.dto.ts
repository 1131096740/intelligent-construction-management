import type { PipeTransform } from "@nestjs/common";
import { createApiValidationPipe } from "../../validation/api-validation";
import { stripUndefinedDtoFields } from "../../validation/dto-input-helpers";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, Equals, IsArray, IsBoolean, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from "class-validator";

export class ConfirmContractSealV2Dto {
  @IsUUID("4", { message: "盖章任务的审批轮次不正确，请刷新后重试" })
  expectedApprovalInstanceId!: string;

  @IsUUID("4", { message: "盖章任务不正确，请刷新后重试" })
  expectedSealTaskId!: string;

  @IsInt({ message: "正文修订不正确，请刷新后重试" })
  @Min(1, { message: "正文修订必须大于0，请刷新后重试" })
  documentContentRevision!: number;

  @Matches(/^[a-f0-9]{64}$/u, { message: "正文校验信息不正确，请刷新后重试" })
  documentContentFingerprint!: string;

  @IsBoolean({ message: "请确认线下盖章已完成" })
  confirmed!: boolean;
}

export class ArchiveSignedContractV2Dto {
  @IsUUID("4")
  expectedApprovalInstanceId!: string;
  @IsUUID("4")
  expectedSealTaskId!: string;
  @IsInt()
  @Min(1)
  documentContentRevision!: number;
  @Matches(/^[a-f0-9]{64}$/u)
  documentContentFingerprint!: string;
  @IsInt()
  @Equals(2, { message: "请使用当前合同归档协议" })
  archiveProtocolVersion!: 2;

  @Equals("generated_approval", { message: "当前入口仅接收本轮审批生成的合同原件" })
  archiveSource!: "generated_approval";

  @IsUUID("4", { message: "本次归档标识不正确，请刷新后重试" })
  idempotencyKey!: string;

  @IsArray()
  @ArrayMinSize(1, { message: "请上传双方签章PDF原件" })
  @ArrayMaxSize(20, { message: "每次最多上传20件归档原件" })
  @ArrayUnique({ message: "归档原件不能重复" })
  @IsUUID("4", { each: true, message: "归档文件标识不正确" })
  fileIds!: string[];

  @Equals(true, { message: "请核对原件与本轮合同内容一致" })
  confirmedMatchingSignedDocument!: true;
}

export class RegisterDirectSignedContractV2Dto {
  @Equals(2, { message: "请使用当前合同归档协议" })
  archiveProtocolVersion!: 2;

  @Equals("direct_signed")
  archiveSource!: "direct_signed";

  @IsUUID("4", { message: "本次归档标识不正确，请刷新后重试" })
  idempotencyKey!: string;

  @IsInt()
  @Min(1, { message: "待登记资料修订不正确，请刷新后重试" })
  expectedDraftRevision!: number;

  @Matches(/^[a-f0-9]{64}$/u, { message: "待登记资料校验信息不正确，请刷新后重试" })
  expectedInputSha256!: string;

  @IsArray()
  @ArrayMinSize(1, { message: "请保留至少一份签章原件" })
  @ArrayMaxSize(20, { message: "每次最多登记20件签章原件" })
  @ArrayUnique({ message: "签章原件不能重复" })
  @IsUUID("4", { each: true, message: "签章原件标识不正确" })
  fileIds!: string[];

  @Equals(true, { message: "请核对签章原件与待登记资料一致" })
  confirmedMatchingSignedDocument!: true;
}

export class SignedContractArchiveV2RequestDto {
  @IsOptional()
  @IsUUID("4", { message: "审批轮次标识不正确，请刷新后重试" })
  expectedApprovalInstanceId?: string;

  @IsOptional()
  @IsUUID("4", { message: "盖章任务标识不正确，请刷新后重试" })
  expectedSealTaskId?: string;

  @IsOptional()
  @IsInt({ message: "正文修订不正确，请刷新后重试" })
  @Min(1, { message: "正文修订必须大于0，请刷新后重试" })
  documentContentRevision?: number;

  @IsOptional()
  @Matches(/^[a-f0-9]{64}$/u, { message: "正文校验信息不正确，请刷新后重试" })
  documentContentFingerprint?: string;

  @IsInt({ message: "请使用当前合同归档协议" })
  @Equals(2, { message: "请使用当前合同归档协议" })
  archiveProtocolVersion!: 2;

  @IsOptional()
  @IsString({ message: "合同归档来源必须是文本" })
  @MaxLength(64, { message: "合同归档来源超出长度限制" })
  archiveSource?: string;

  @IsUUID("4", { message: "本次归档标识不正确，请刷新后重试" })
  idempotencyKey!: string;

  @IsOptional()
  @IsInt({ message: "待登记资料修订不正确，请刷新后重试" })
  @Min(1, { message: "待登记资料修订不正确，请刷新后重试" })
  expectedDraftRevision?: number;

  @IsOptional()
  @Matches(/^[a-f0-9]{64}$/u, { message: "待登记资料校验信息不正确，请刷新后重试" })
  expectedInputSha256?: string;

  @IsArray({ message: "请保留至少一份签章原件" })
  @ArrayMinSize(1, { message: "请保留至少一份签章原件" })
  @ArrayMaxSize(20, { message: "每次最多上传20件归档原件" })
  @ArrayUnique({ message: "归档原件不能重复" })
  @IsUUID("4", { each: true, message: "归档文件标识不正确" })
  fileIds!: string[];

  @Equals(true, { message: "请核对原件与本轮合同内容一致" })
  confirmedMatchingSignedDocument!: true;
}

export type SignedContractArchiveV2Request = ArchiveSignedContractV2Dto | RegisterDirectSignedContractV2Dto;

export class SignedContractArchiveV2Pipe implements PipeTransform<unknown, Promise<SignedContractArchiveV2Request>> {
  private readonly validation = createApiValidationPipe();

  transform(value: unknown): Promise<SignedContractArchiveV2Request> {
    const cleaned = stripUndefinedDtoFields(value);
    const source = cleaned && typeof cleaned === "object" && !Array.isArray(cleaned)
      ? (cleaned as Record<string, unknown>).archiveSource : undefined;
    const metatype = source === "direct_signed" ? RegisterDirectSignedContractV2Dto : ArchiveSignedContractV2Dto;
    return this.validation.transform(cleaned, { type: "body", metatype });
  }
}

/** Only the exact pre-DML busy branch, after TX exit and a fresh unknown key. */
export interface ContractArchiveBindingBusyResponse {
  statusCode: 409;
  error: "Conflict";
  code: "CONTRACT_ARCHIVE_BINDING_BUSY";
  attemptOutcome: "not_applied";
  message: string;
}

export class SubmitSignedContractArchiveV2Dto {
  @IsUUID("4", { message: "审批轮次标识不正确，请刷新后重试" })
  expectedApprovalInstanceId!: string;

  @IsUUID("4", { message: "盖章任务标识不正确，请刷新后重试" })
  expectedSealTaskId!: string;

  @IsInt({ message: "正文修订号不正确，请刷新后重试" })
  @Min(1, { message: "正文修订号必须大于0，请刷新后重试" })
  documentContentRevision!: number;

  @Matches(/^[a-f0-9]{64}$/u, { message: "正文校验指纹不正确，请刷新后重试" })
  documentContentFingerprint!: string;

  @IsArray({ message: "请上传双方签章PDF原件" })
  @ArrayMinSize(1, { message: "请上传至少1份双方签章PDF原件" })
  @ArrayMaxSize(20, { message: "每次最多上传20件归档原件" })
  @ArrayUnique({ message: "归档原件不能重复" })
  @IsUUID("4", { each: true, message: "归档文件标识不正确" })
  fileIds!: string[];

  @Equals(true, { message: "请核对原件与本轮合同内容一致" })
  confirmedMatchingSignedDocument!: true;
}

export class ConfirmSignedContractArchiveV2Dto {
  @IsUUID("4", { message: "本次确认标识不正确，请刷新后重试" })
  idempotencyKey!: string;

  @Equals(true, { message: "请先确认已核对双方签章原件与本轮合同内容一致" })
  confirmedMatchingSignedDocument!: true;
}

export class ReturnSignedContractArchiveV2Dto {
  @IsString({ message: "请填写退回补正原因" })
  @MinLength(1, { message: "退回补正原因不能为空" })
  @MaxLength(500, { message: "退回补正原因不能超过500字" })
  reason!: string;
}

export class WithdrawSignedContractArchiveV2Dto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文字" })
  @MaxLength(500, { message: "撤回原因不能超过500字" })
  reason?: string;
}
