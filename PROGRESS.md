# 建工智管当前状态

## 2026-12-13 生产全量上线 `f44b73fc9`（迁移 `391 → 392` · 网络安全大升级阶段 0 紧急止血 + Cookie-only 模式）

- **线上版本**：前后端 `f44b73fc9c61c3eee3e6fc247e0ee02b77c1d897`（PR `#756`，`main` 全量 CI `#49083911766` 13/13 全绿）；数据库迁移基线推进至 **392**（`20261213130000_sms_challenge_login_2fa_purpose`）；生产 `/etc/jiangkong/api.env` 已启用 `AUTH_COOKIE_REFRESH_ONLY=true`。
- **核心交付**：
  1. **4 项 P0 级高危封堵**：业主主合同同源 `blob:` XSS 三层防线（魔数校验+规范 MIME+前端安全白名单）、`payments/:id/pdf-archive` 与 `FileService` fail-closed 阻断跨项目文件洗白/封锁、LibreOffice 4 条转 PDF 链路统一 OOXML 校验与子进程环境裁剪、短信 24h 熔断回滚+三重隔离+2FA `nonce` 限流；
  2. **拆掉 2 颗线上定时雷 & 全站高频越权清理**：迁移 `#392` 补齐 `SmsChallenge_purpose_check` 允许 `login_2fa`；草稿清理脚本补排 `UserFormDraftAttachment`；补齐 `PermissionGuard` 及多域越权/PII 脱敏、清除硬编码手机号并升 `qs@6.16.1`。详见回执 [2026-12-13-prod-f44b73fc9-phase0-security-hardening-receipt.md](docs/progress/2026-12-13-prod-f44b73fc9-phase0-security-hardening-receipt.md)。
- **备份与回滚点**：上线前全库异机备 `/srv/jiangkong-backups/db/jiangkong-20261213-162301.dump`（`11,950,943` 字节，含 `.sha256` 与成都 COS `.offsite.json`）；运行目录快照 `/srv/jiangkong/.deploy-evidence.nuZ999dM/previous-runtime/{api,web-admin}`（上一版 `2782f54b3`）；env 备份 `/etc/jiangkong/api.env.bak-*`。
- **上线验收**：8 项核心服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中 `/assets/index-Cto1MNqu.js` `200`、`/api/health` 与 `/api/health/readiness` `200`、未鉴权 `/api/contracts` `401`，`SmsChallenge_purpose_check` 实测已含 `login_2fa`，API（`PID 3136112`）重启后 0 警告；可用内存 `2.8Gi`、磁盘 `42%`（剩余 `34G`）。
- **下一步**：按总控 Epic `#757` 分独立 `/swarm` 窗口串行推进阶段 1 + 阶段 2A（优先窗口 1：`#758` S1-1 资金红线与 PG 防篡改；窗口 6B 暂缓）；关注次日 `04:40` 草稿清理与 `07:30` 对账巡检日志；上一份回执见 [2026-12-11-prod-2782f54b3-brand-logo-svg-receipt.md](docs/progress/2026-12-11-prod-2782f54b3-brand-logo-svg-receipt.md)。
