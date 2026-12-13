import type { BusinessAction } from "@jiangkong/shared-domain";
import { IsOptional, IsString, MaxLength } from "class-validator";
import { IsRequiredText } from "../../validation/static-field-validation";

export class CreateApprovalDelegationDto {
  @IsRequiredText({
    requiredMessage: "请选择被委托人",
    typeMessage: "被委托人必须是文字",
    blankMessage: "请选择被委托人"
  })
  @MaxLength(128, { message: "被委托人标识超出长度限制" })
  toUserId!: string;

  @IsRequiredText({
    requiredMessage: "请选择委托开始时间",
    typeMessage: "委托开始时间必须是文字",
    blankMessage: "请选择委托开始时间"
  })
  @MaxLength(64, { message: "委托开始时间格式不正确" })
  startsAt!: string;

  @IsRequiredText({
    requiredMessage: "请选择委托结束时间",
    typeMessage: "委托结束时间必须是文字",
    blankMessage: "请选择委托结束时间"
  })
  @MaxLength(64, { message: "委托结束时间格式不正确" })
  endsAt!: string;

  @IsOptional()
  @IsString({ message: "委托动作标识必须是文字" })
  @MaxLength(128, { message: "委托动作标识超出长度限制" })
  actionKey?: BusinessAction;

  @IsOptional()
  @IsString({ message: "委托资源类型必须是文字" })
  @MaxLength(128, { message: "委托资源类型超出长度限制" })
  resourceType?: string;

  @IsOptional()
  @IsString({ message: "委托资源标识必须是文字" })
  @MaxLength(256, { message: "委托资源标识超出长度限制" })
  resourceId?: string;
}
