# 腾讯云 COS 防公开策略、服务端加密与防勒索 WORM 不可变锁操作手册

> **适用对象**：建工智管单一业务所有者与 AI 运维助手  
> **适用资产**：
> - 业务私有桶：`jiangkong-prod-files-1438687719`（地域：`ap-chengdu`）
> - 异机备份私有桶：`jiangkong-prod-db-backups-1438687719`（地域：`ap-chengdu`）

> [!CAUTION]
> **高危不可逆操作警示（请务必先读！）**  
> 腾讯云 COS **合规保留策略（Compliance Mode WORM）**一旦锁定生效，在设定的保留期（如 30 天）内，**连主账号（Root）与腾讯云客服也无法提前删除或缩短保留期**，且会持续产生对应存储费用。  
> 1. **必须先在临时测试桶演练通过**，确认备份上传与定时核验无误；  
> 2. **任何生产桶控制台写入动作，必须先向所有者用大白话说明改动范围、费用与不可逆边界，获明确确认后才可执行**；  
> 3. 本手册与对应代码 PR 仅提供验证步骤与最小权限策略模板，不自动修改线上云控制台配置。

---

## 一、应用层基线（已由代码自动启用）

- **业务附件上传**：后端 `PrivateFileStorage` 对所有 COS `PUT` 上传默认携带：
  - `x-cos-server-side-encryption: AES256`（COS 托管静态落盘加密；如需应急回退，可在 `/etc/jiangkong/api.env` 临时设置 `COS_SERVER_SIDE_ENCRYPTION=none`）
  - `Content-MD5`（上传字节完整性校验，纳入 COS 签名头，防网络传输静默损坏）
- **历史老对象兼容**：已有未加密的老附件继续按原对象键与版本 ID 正常读取，无需重传或迁移。

---

## 二、业务私有桶加固（`jiangkong-prod-files-1438687719`）

### 步骤 1：核对私有读写与默认服务端加密
1. 登录 [腾讯云对象存储 COS 控制台](https://console.cloud.tencent.com/cos) → 进入存储桶 `jiangkong-prod-files-1438687719`（成都）。
2. **权限管理 → 存储桶访问权限**：确认访问权限为 **私有读写**（严禁公有读/公有读写）。
3. **安全管理 → 服务端加密**：开启默认加密，算法选择 **SSE-COS（AES-256）**（兜底保障即使未来有手工上传也默认加密）。
4. **基础配置 → 版本控制**：确认已为 **开启** 状态（防误删覆盖）。

### 步骤 2：配置 Bucket Policy 硬拒公开读与非加密写入
进入 **权限管理 → 存储桶访问策略（Policy）→ 添加策略 → 语法模式**，将 `<主账号APPID>` 替换为实际 `1438687719`（或控制台自动补全的 `qcs::cos:ap-chengdu:uid/1438687719:...`）：

```json
{
  "version": "2.0",
  "Statement": [
    {
      "Sid": "DenyAnonymousAndPublicAcl",
      "Effect": "Deny",
      "Principal": { "qcs": ["qcs::cam::anyone:anyone"] },
      "Action": [
        "name/cos:GetObject",
        "name/cos:GetBucket",
        "name/cos:HeadObject",
        "name/cos:PutObject",
        "name/cos:PutBucketACL",
        "name/cos:PutObjectACL"
      ],
      "Resource": [
        "qcs::cos:ap-chengdu:uid/1438687719:jiangkong-prod-files-1438687719",
        "qcs::cos:ap-chengdu:uid/1438687719:jiangkong-prod-files-1438687719/*"
      ]
    },
    {
      "Sid": "DenyPublicAclHeaderOnWrite",
      "Effect": "Deny",
      "Principal": { "qcs": ["qcs::cam::anyone:anyone"] },
      "Action": ["name/cos:PutObject", "name/cos:PutObjectACL", "name/cos:PutBucketACL"],
      "Resource": [
        "qcs::cos:ap-chengdu:uid/1438687719:jiangkong-prod-files-1438687719",
        "qcs::cos:ap-chengdu:uid/1438687719:jiangkong-prod-files-1438687719/*"
      ],
      "Condition": {
        "string_equal": {
          "cos:x-cos-acl": ["public-read", "public-read-write"]
        }
      }
    }
  ]
}
```

---

## 三、异机备份桶防勒索加固（`jiangkong-prod-db-backups-1438687719`）

目标：**即使生产服务器被攻破或备份密钥泄露，攻击者也无法删除、篡改或覆盖云端近 30 天历史数据库备份。**

### 步骤 1：开启版本控制与服务端加密
1. 进入存储桶 `jiangkong-prod-db-backups-1438687719`（成都）。
2. **基础配置 → 版本控制**：设置为 **开启**。
3. **安全管理 → 服务端加密**：开启 **SSE-COS（AES-256）**。

### 步骤 2：配置 30 天 WORM 不可变保留策略（务必先测再锁！）
1. 进入 **数据保护 → 不可变存储（合规保留策略 / WORM）**。
2. 新建策略：
   - 保护范围：前缀 `database-backups/`（或整桶）
   - 保留天数：**`30` 天**
3. **演练建议**：先新建一个临时测试桶演练 1 天策略，验证写入成功、删除返回 `403 AccessDenied` 且不会破坏 `cos-backup-transfer.mjs` 上传；确认无误并经所有者再次确认后，再对生产备份桶点击「锁定策略」。
4. 同步在 **基础配置 → 生命周期** 为历史非当前版本设置过期清理（例如超过 90 天自动转低频或过期，避免无限制堆积费用；生命周期到期时间必须 **大于** WORM 保留天数）。

### 步骤 3：收紧备份专用 CAM 子账号策略（显式拒绝一切删除）
在 **访问管理（CAM）→ 用户 → 生产备份专用子账号 → 权限** 中附加如下最小拒绝策略（与既有只允许 `PutObject`/`HeadObject`/`GetObject` 的允许策略叠加，显式 `Deny` 优先级最高）：

```json
{
  "version": "2.0",
  "Statement": [
    {
      "Sid": "DenyBackupDeleteAndAbort",
      "Effect": "Deny",
      "Action": [
        "name/cos:DeleteObject",
        "name/cos:DeleteMultipleObjects",
        "name/cos:DeleteObjectVersion",
        "name/cos:AbortMultipartUpload",
        "name/cos:PutBucketACL",
        "name/cos:PutBucketPolicy",
        "name/cos:DeleteBucketPolicy"
      ],
      "Resource": [
        "qcs::cos:ap-chengdu:uid/1438687719:jiangkong-prod-db-backups-1438687719",
        "qcs::cos:ap-chengdu:uid/1438687719:jiangkong-prod-db-backups-1438687719/*"
      ]
    }
  ]
}
```

---

## 四、只读核验清单（配置完成后执行）

1. **匿名访问拒绝验证**：使用无凭证 `curl -I https://jiangkong-prod-files-1438687719.cos.ap-chengdu.myqcloud.com/`，必须返回 **`403 Forbidden`**。
2. **新上传 AES256 加密验证**：在系统中上传一份测试 PDF，在 COS 控制台查看对象属性，确认 `x-cos-server-side-encryption = AES256`。
3. **备份只增不删验证**：使用备份子账号尝试删除测试前缀对象，必须返回 **`403 AccessDenied`**；次日 03:15 查看 `journalctl -u jiangkong-db-backup-monitor.service -n 5`，确认日备上传与校验正常绿灯。

---

## 五、回滚与应急说明

- **代码层 AES256 回退**：如遇极端兼容性问题，在 `/etc/jiangkong/api.env` 设置 `COS_SERVER_SIDE_ENCRYPTION=none` 并重启 `jiangkong-api` 即可即时关闭，不影响已有对象读取。
- **Bucket Policy / CAM Policy 回退**：主账号可随时在腾讯云控制台移除或调整自定义策略。
- **WORM 合规锁不可回退**：一旦对生产桶点击「锁定」，保留期内无法提前解除，仅能等待到期自动解锁，因此请严格遵守「先测试桶演练 → 所有者确认 → 再锁定」顺序。
