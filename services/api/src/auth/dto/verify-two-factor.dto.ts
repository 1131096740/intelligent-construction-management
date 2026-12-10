import { IsNotEmpty, IsString, Matches } from "class-validator";

export class VerifyTwoFactorLoginDto {
  @IsString({ message: "二次验证令牌必须是字符串" })
  @IsNotEmpty({ message: "二次验证会话已失效，请重新登录" })
  challengeToken!: string;

  @IsString({ message: "短信验证码必须是字符串" })
  @Matches(/^\d{6}$/u, { message: "请输入6位短信验证码" })
  code!: string;
}

export class ResendTwoFactorLoginDto {
  @IsString({ message: "二次验证令牌必须是字符串" })
  @IsNotEmpty({ message: "二次验证会话已失效，请重新登录" })
  challengeToken!: string;
}
