# 2026-12-13 生产全量上线验收回执（`f44b73fc9` · 迁移 `391 → 392` · 网络安全大升级阶段 0 紧急止血 + `AUTH_COOKIE_REFRESH_ONLY=true`）

## 1. 发布概况

- **发布与验收时间**：2026-12-13 16:23 CST（已获所有者明确授权执行发布与开启 `AUTH_COOKIE_REFRESH_ONLY=true`）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：官方全量发布（`/srv/jiangkong/releases/f44b73fc9c61c3eee3e6fc247e0ee02b77c1d897`，`scripts/ops/deploy-production-server.sh`，`DEPLOY_SCOPE=full`，`NODE_OPTIONS=--max-old-space-size=2560`，耗时 `4m12s`，`stage`/`snapshot`/`installed` 文件清单比对 `0` 差异）
- **线上版本 SHA**：`f44b73fc9c61c3eee3e6fc247e0ee02b77c1d897`（由前一线上基线 `2782f54b3` 升版，合入 PR `#756`）
- **数据库迁移基线**：**`391 → 392`**（新增单事务幂等迁移 `20261213130000_sms_challenge_login_2fa_purpose`，重建 `SmsChallenge_purpose_check` 允许 `login_2fa`，零数据改写）
- **生产配置变更**：先留存 `0600 root:root` 备份 `/etc/jiangkong/api.env.bak-*`，随后开启 `AUTH_COOKIE_REFRESH_ONLY=true`（7 天刷新令牌迁出 `localStorage`，仅走 `HttpOnly; Secure; SameSite=Lax` Cookie）
- **发版前 CI 证据**：`main` 全量 CI Run `#49083911766` 13/13 全部门禁通过（`success`），含 Quality gates、Playwright P0 冒烟、API 4 分片单测、Web 单测、Shared Domain 单测、3 组 PostgreSQL 16 核心门禁与最小权限校验。

## 2. 备份与回滚点

- **上线前全库异机备份**：`/srv/jiangkong-backups/db/jiangkong-20261213-162301.dump`（`11,950,943` 字节，已核验 `.sha256` 97 字节与成都 COS `.offsite.json` 508 字节）。
- **应用运行目录回滚快照**：`/srv/jiangkong/.deploy-evidence.nuZ999dM/previous-runtime/{api,web-admin}`（上一版 `2782f54b3` 完整运行目录，文件清单比对 `0` 差异）。
- **环境变量回滚点**：`/etc/jiangkong/api.env.bak-*`（`0600 root:root`）。

## 3. 核心安全交付（PR `#756`）

1. **4 项 P0 级高危漏洞封堵**：业主主合同同源 `blob:` XSS 三层封堵（后端魔数校验+规范 MIME 覆写、`OwnerContractPanel` 补 `preview`、前端 `openBlobInNewTab` 强制安全白名单）；`POST /payments/:id/pdf-archive` 与 `FileService` fail-closed 阻断跨项目私有文件洗白与永久封锁；LibreOffice 4 条转 PDF 链路统一接入 `ooxml-security-validator.ts` 并剥离 `soffice`/`fc-match` 子进程敏感环境变量；`AuthRateLimitService` 超限回滚 + `SmsVerificationService` 按 `(phone, purpose)` 隔离与防枚举/发信配额解耦。
2. **拆掉 2 颗线上定时雷**：迁移 `#392` 补齐 `SmsChallenge_purpose_check` 允许 `'login_2fa'`，解除高管新设备触发 2FA 报错锁死风险；`execute-contract-draft-retention.cjs` 补排 `UserFormDraftAttachment`，杜绝凌晨 04:40 定时清理误删在用个人草稿 COS 原件。
3. **全站高频越权与 PII 清理**：`PermissionGuard` 拒绝非字符串对象注入与多参数项目遮蔽，补齐合作单位/资金工作台/档案/归档打包/暂支/报销选单/审批风控/合同与付款选单/批量导出/负结算追回/表外与业主合同脱敏/通讯录与花名册脱敏/代建账号 24h 过期；清除 `create-trial-users.cjs` 硬编码手机号并从发布包排除；升级 `qs@6.16.1`。

## 4. 线上验收结果（`2026-12-13 16:23 CST` 实测）

| 验收项 | 实测结果 |
| --- | --- |
| 8 项核心服务与定时守护 | `jiangkong-api`、`nginx`、`postgresql`、`jxc-erp`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer` **8/8 全部 `active`** |
| 运维健康探针 | `sudo /usr/local/bin/jiangkong-healthcheck` 返回 **`runtime health ok`** |
| 数据库迁移 `#392` 与配置 | `SmsChallenge_purpose_check` 实测已含 `'login_2fa'`，5 份运行角色权限脚本 `0` 报错；`/etc/jiangkong/api.env` 已生效 `AUTH_COOKIE_REFRESH_ONLY=true` |
| 外网金丝雀（`https://jgzg.site`） | 首页 `/` `200` 命中新入口 **`/assets/index-Cto1MNqu.js`** `200`；`/api/health` `200`；`/api/health/readiness` `200`；未鉴权 `/api/contracts` 返回 `401` |
| API 日志与资源余量 | `jiangkong-api`（`MainPID=3136112`，`16:23:10 CST` 启动）重启后警告日志 **0 条**；可用内存 **`2.8Gi`**（总量 `3.6Gi`，已用 `863Mi`）；根分区 `/` 占用 **`42%`**（剩余 `34G`） |
