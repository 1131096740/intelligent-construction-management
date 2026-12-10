import { IsNotEmpty, IsString } from "class-validator";

export class VerifyPasswordDto {
  @IsString({ message: "当前密码必须是字符串" })
  @IsNotEmpty({ message: "请输入当前登录密码" })
  password!: string;
}
