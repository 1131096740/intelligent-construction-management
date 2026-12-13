import { IsNotEmpty, IsOptional, IsString, Length } from "class-validator";

export class LoginDto {
  @IsString({ message: "手机号必须是字符串" })
  @IsNotEmpty({ message: "请输入手机号" })
  phone!: string;

  @IsString({ message: "密码必须是字符串" })
  @IsNotEmpty({ message: "请输入登录密码" })
  password!: string;

  @IsOptional()
  @IsString({ message: "应急逃生令牌格式无效" })
  @Length(16, 512, { message: "应急逃生令牌格式无效" })
  emergencyEscapeToken?: string;
}
