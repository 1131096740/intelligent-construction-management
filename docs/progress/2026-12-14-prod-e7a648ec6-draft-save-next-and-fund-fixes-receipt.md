# 2026-12-14 生产全量上线（全站 6 表单「存稿并录下一笔」+ 资金账户读取异常修复）验收回执

- **上线时间**：2026-12-14 15:44 – 15:46 CST（获业务所有者明确确认「确认上线」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`9c6e6f7f7`（`#777` 只读事务行锁热修，14:36 上线；再上一版 `2a6f44dd6`） → `e7a648ec62d142b873cd363a095b41f3296849aa`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）
- **数据库迁移基线**：保持 **`394`**（本次 0 新增迁移，运行时权限脚本复核无差异）
- **发布方式**：使用 GitHub Actions 脱机构建的不可变 Linux x64 发布包 `jiangkong-release-prod-20261214-e7a648ec62d1.tar.gz`（Run `#49234445985`，`116,999,254` 字节，SHA256 `100d3d318990004259968ee0a2c69319ac042c68054b1a4a0cdc854c5cf76348`），全量 10 份阶段/快照/安装清单元数据核验 `0` 差异，生产机全程 0 次 `pnpm install`（`70s` 一次成功）。

## 1. 涵盖的已合并 PR 清单（自 `2a6f44dd6` 起，`main` 全量 CI `#49233405519` 与 Gitleaks `#49233405584` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#777` | `9c6e6f7f7` | 修复存在待复核余额核对更正时，`GET /fund-accounts` 等只读事务误触发 `SELECT FOR UPDATE/SHARE` 导致 PostgreSQL `25006` 报错的问题（此前于 14:36 热修上线，本版完整包含） |
| 2 | `#778` | `a2c2d4d7f` | 定稿三份资金域正式规格（对上收款联动、垫资滚动归还补录、公司银行手续费），纯文档无运行时变更 |
| 3 | `#791` | `64517966d` | 扩展通用草稿底座 `useServerFormDraft` 支持 `saveDraftAndStartNext`，全站 6 个草稿表单（线下已付补录、项目现金回流、垫资与借款、营业外收入、付款工作台、待补合同暂付款）底部提交按钮旁统一新增「存稿并录下一笔」；切下一笔时 4 个资金表单保留当前账户、付款与暂付款类保留当前项目，金额/日期/业务类型/收款方/摘要/附件/密码全部清空防串单 |
| 4 | `#792` | `e7a648ec6` | 修复报销/借款/批量付款页面在资金账户读取失败时误弹「尚未完成期初余额核对」提示的问题 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261214-154517.dump`（由发版脚本自动校验本地与异机落盘）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.srAQvAYB/previous-runtime/{api,web-admin}`（上一版 `9c6e6f7f7`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`e7a648ec6`、`9c6e6f7f7`、`2a6f44dd6`），自动清理更旧的 `482c56a1f`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-MINRWXtK.js`（`200`），`Content-Security-Policy-Report-Only`、`Strict-Transport-Security` 与 `X-Frame-Options: DENY` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - `GET https://jgzg.site/api/contracts` → `401`
  - `GET https://jgzg.site/.env` → `403`
  - `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 3490618`（2026-12-14 15:45:30 CST 启动，Node `v22.24.0`），重启后 0 条告警/错误日志
  - 主机资源：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）
